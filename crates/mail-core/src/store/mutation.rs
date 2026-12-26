use rusqlite::{params, Connection};

use super::{delete_messages_on, get_folder_on, Flags, MailError, Store};

const SELECT_GENERATIONS: &str =
    "SELECT u.value, m.uidvalidity FROM json_each(?3) u LEFT JOIN messages m \
     ON m.account_id = ?1 AND m.folder_path = ?2 AND m.uid = u.value";
const UPDATE_FLAGS: &str = "UPDATE messages SET unread = ?4, starred = ?5 WHERE account_id = ?1 \
     AND folder_path = ?2 AND uid IN (SELECT value FROM json_each(?3))";

#[derive(Clone, Copy)]
pub enum Mutation<'a> {
    Flags(&'a [u32], Flags),
    Answered(u32),
    Move(&'a [u32], &'a str),
    Delete(&'a [u32]),
    Purge,
}

impl Mutation<'_> {
    fn uidvalidity_on(
        self,
        conn: &Connection,
        account: &str,
        path: &str,
        mut expected: Option<u32>,
    ) -> Result<Option<u32>, MailError> {
        let mut check = |value: u32| {
            if value != 0 && *expected.get_or_insert(value) != value {
                return Err(MailError::UidValidity);
            }
            Ok(())
        };
        // A sync records the folder generation after importing its messages.
        let folder = get_folder_on(conn, account, path)?.map(|folder| folder.uidvalidity);
        if let Some(value) = folder {
            check(value)?;
        }
        if matches!(self, Self::Purge) || folder.unwrap_or_default() == 0 {
            let mut stmt = conn.prepare(
                "SELECT DISTINCT uidvalidity FROM messages WHERE account_id = ?1 AND folder_path = ?2",
            )?;
            for value in stmt.query_map(params![account, path], |row| row.get(0))? {
                check(value?)?;
            }
        }
        let uids = match &self {
            Self::Purge => return Ok(expected),
            Self::Answered(uid) => std::slice::from_ref(uid),
            Self::Flags(uids, _) | Self::Move(uids, _) | Self::Delete(uids) => *uids,
        };
        let mut stmt = conn.prepare_cached(SELECT_GENERATIONS)?;
        let mut rows = stmt.query(params![account, path, serde_json::to_string(uids)?])?;
        let mut missing = None;
        while let Some(row) = rows.next()? {
            match row.get::<_, Option<u32>>(1)? {
                Some(value) => check(value)?,
                None => missing = Some(row.get::<_, u32>(0)?),
            }
        }
        if let (Self::Flags(..) | Self::Answered(_), Some(uid)) = (self, missing) {
            return Err(MailError::InvalidData(format!(
                "message {uid} introuvable dans « {path} » du compte « {account} »"
            )));
        }
        Ok(expected)
    }
}

impl Store {
    pub fn mutation_uidvalidity(
        &self,
        account: &str,
        path: &str,
        mutation: Mutation<'_>,
        expected: Option<u32>,
    ) -> Result<Option<u32>, MailError> {
        let conn = self.read_conn()?;
        mutation.uidvalidity_on(&conn, account, path, expected)
    }

    /// Commit only after IMAP success. A concurrent sync may already have reused
    /// the UIDs, so the final check and every related write share a transaction.
    pub(crate) fn apply_mutation(
        &self,
        account: &str,
        path: &str,
        mutation: Mutation<'_>,
        uidvalidity: u32,
    ) -> Result<(), MailError> {
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        mutation.uidvalidity_on(&tx, account, path, Some(uidvalidity))?;
        match mutation {
            Mutation::Flags(uids, flags) => {
                tx.prepare_cached(UPDATE_FLAGS)?.execute(params![
                    account,
                    path,
                    serde_json::to_string(uids)?,
                    flags.unread,
                    flags.starred
                ])?;
            }
            Mutation::Answered(uid) => {
                tx.execute(
                    "UPDATE messages SET answered = 1 WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3",
                    params![account, path, uid],
                )?;
            }
            Mutation::Move(uids, _) | Mutation::Delete(uids) => {
                delete_messages_on(&tx, account, path, uids)?;
            }
            Mutation::Purge => {
                Self::clear_folder_on(&tx, account, path)?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bulk_flags_look_up_each_uid_instead_of_scanning_the_folder() {
        let store = Store::open_in_memory().unwrap();
        store.migrate().unwrap();
        let conn = store.conn().unwrap();
        for sql in [SELECT_GENERATIONS, UPDATE_FLAGS] {
            let mut statement = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
            let args = params!["a", "INBOX", "[1,3]", true, false];
            let plan = statement
                .query_map(&args[..statement.parameter_count()], |row| {
                    row.get::<_, String>(3)
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            // An index on (account_id, folder_path) alone still reads every message.
            assert!(
                plan.iter()
                    .any(|step| step.contains("account_id=? AND folder_path=? AND uid=?")),
                "{sql}: {plan:?}"
            );
        }
    }

    #[test]
    fn reused_uid_cannot_be_modified_or_hidden_by_an_in_flight_mutation() {
        let store = Store::open_in_memory().unwrap();
        store.migrate().unwrap();
        store.conn().unwrap().execute_batch(
            "INSERT INTO folders (account_id, path, name, role, uidvalidity, uidnext)
             VALUES ('a', 'INBOX', 'Inbox', 'inbox', 7, 3);
             INSERT INTO messages (account_id, folder_path, uid, uidvalidity, unread, starred, answered)
             VALUES ('a', 'INBOX', 1, 7, 1, 0, 1), ('a', 'INBOX', 2, 7, 1, 0, 0);"
        ).unwrap();
        let actions = [
            Mutation::Flags(&[1, 2], Flags::default()),
            Mutation::Answered(2),
            Mutation::Move(&[1, 2], "Trash"),
            Mutation::Delete(&[1, 2]),
            Mutation::Purge,
        ];
        for action in actions {
            assert_eq!(
                store
                    .mutation_uidvalidity("a", "INBOX", action, None)
                    .unwrap(),
                Some(7)
            );
        }
        store.tombstone_uids("a", "INBOX", 7, [2]);
        // Sync has replaced a row but has not yet advanced the folder record.
        store
            .conn()
            .unwrap()
            .execute("UPDATE messages SET uidvalidity = 8 WHERE uid = 2", [])
            .unwrap();
        let before = store.flags_in_folder("a", "INBOX").unwrap();
        for action in actions {
            assert!(matches!(
                store.apply_mutation("a", "INBOX", action, 7),
                Err(MailError::UidValidity)
            ));
            assert_eq!(store.flags_in_folder("a", "INBOX").unwrap(), before);
        }
        assert!(store.is_tombstoned_in("a", "INBOX", 7, 2));
        assert!(!store.is_tombstoned_in("a", "INBOX", 8, 2));
    }
}

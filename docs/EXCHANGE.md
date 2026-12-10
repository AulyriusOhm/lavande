# Compatibilité Microsoft Exchange

Lavande est un client **IMAP + SMTP** (avec OAuth2 `XOAUTH2` et mot de passe `PLAIN`/`LOGIN`). Ce document précise exactement ce qui fonctionne avec **Exchange Online (Microsoft 365 / Outlook.com)** et **Exchange Server (on-premise)**, ainsi que les limites protocolaires à connaître.

## Résumé rapide

| Environnement | Mails (réception / envoi) | Authentification | Agenda | Contacts |
|---|---|---|---|---|
| **Outlook.com / Hotmail / Live** | **Oui** (`outlook.office365.com:993` TLS + `smtp.office365.com:587` STARTTLS) | **OAuth2** (flux appareil Microsoft intégré) | Lecture seule via lien ICS publié | Non (pas de CardDAV) |
| **Exchange Online (Microsoft 365 pro)** | **Oui** si IMAP4 + SMTP AUTH sont autorisés sur le tenant/la boîte | **OAuth2** (flux appareil ou client Entra ID du tenant) | Lecture seule via lien ICS | Non (pas de CardDAV) |
| **Exchange On-Premise (2016 / 2019 / SE)** | **Oui** si IMAP4 + SMTP AUTH (`PLAIN`/`LOGIN` sur TLS) sont activés | **Mot de passe** (ou OAuth2 personnalisé si Hybrid Modern Auth) | Non natif (ICS ou DavMail) | Non natif (DavMail) |
| **Exchange sans IMAP/SMTP** (EWS / MAPI / ActiveSync seuls) | **Non en direct** (passerelle **DavMail** requise) | — | Via DavMail (CalDAV) | Via DavMail (CardDAV) |

## Exchange Online (Microsoft 365 / Outlook.com)

### Ce qui est pris en charge
- **Autodétection** : les domaines Microsoft (`outlook.com`, `hotmail.com`, `live.com`…) sont détectés via ISPDB, et les domaines d'entreprise personnalisés hébergés sur Microsoft 365 (MX `*.mail.protection.outlook.com`) sont automatiquement reconnus avec `outlook.office365.com:993` (TLS) et `smtp.office365.com:587` (STARTTLS) en OAuth2.
- **Authentification OAuth2 `XOAUTH2`** : flux appareil RFC 8628 (`microsoft.com/devicelogin`) avec les scopes `IMAP.AccessAsUser.All` + `SMTP.Send` + `offline_access`. Fonctionne en mode local, remote et webmail.
- **Spécificités Exchange déjà gérées** :
  - Sérialisation des connexions IMAP par compte et réessai automatique sur le throttle Microsoft (*« User is authenticated but not connected. »*).
  - Garde anti-résurrection des UID après `MOVE` (latence d'indexation Exchange).
  - Conversion des fuseaux horaires Windows dans les invitations `.ics` (ex. `Romance Standard Time` → `Europe/Paris`).
  - Lecture des claims Entra ID `email`, `preferred_username` et `upn` dans l'`id_token`, et utilisation cohérente de l'identifiant (`username` ou `email`) en `XOAUTH2` sur IMAP et SMTP.

### Limites côté Microsoft 365 / Entra ID
1. **SMTP AUTH désactivé par défaut sur les nouveaux tenants** : Microsoft coupe `SmtpClientAuthenticationDisabled` au niveau organisation ou boîte. L'administrateur Microsoft 365 doit autoriser **IMAP** et **Authenticated SMTP** sur la boîte concernée (Centre d'administration Microsoft 365 → Utilisateurs → Courrier → Gérer les applications de messagerie).
2. **Politiques Entra ID (Admin Consent / Conditional Access)** :
   - Certains tenants interdisent le consentement utilisateur pour des applications tierces (dont le client public embarqué) ou bloquent le **Device Code Flow** par stratégie Conditional Access.
   - Dans ce cas, l'administrateur doit approuver l'application ou déclarer une application Entra ID interne dans son tenant (permissions déléguées `IMAP.AccessAsUser.All` + `SMTP.Send`), puis saisir son `Client ID` et ses endpoints `/<tenant-id>/oauth2/v2.0/...`.
3. **Agenda et contacts** : Exchange Online n'expose ni **CalDAV** ni **CardDAV** (uniquement Microsoft Graph API / EWS). Les invitations `.ics` reçues par mail et les abonnements ICS en lecture seule fonctionnent ; la synchro bidirectionnelle d'agenda/contacts Exchange nécessiterait un connecteur Microsoft Graph dédié.

## Exchange On-Premise (2016 / 2019 / Subscription Edition)

### Ce qui fonctionne
- Connexion **IMAP4 + SMTP** avec mot de passe (`AUTHENTICATE PLAIN` puis `LOGIN` sur TLS 993 / STARTTLS 143 et SMTP 587/465).
- Identifiant distinct de l'adresse e-mail supporté (ex. `DOMAINE\identifiant` ou UPN `prenom.nom@corp.local`).
- Certificats internes ou auto-signés d'entreprise pris en charge via l'option **Faire confiance au certificat**.

### Limites On-Premise
- **NTLM / Kerberos (GSSAPI)** : non supportés sur IMAP/SMTP ; le serveur Exchange doit autoriser `PLAIN` ou `LOGIN` sur TLS/STARTTLS.
- **EWS / ActiveSync / MAPI-over-HTTP** : non supportés nativement. Si IMAP4/SMTP sont désactivés sur le serveur Exchange, utiliser une passerelle locale **DavMail** qui expose IMAP, SMTP, CalDAV et CardDAV à Lavande.

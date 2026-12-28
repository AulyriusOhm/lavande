package mail.lavande.app

import android.app.PendingIntent
import android.content.Context
import java.util.UUID

object WidgetActions {
  fun open(context: Context, action: String, id: String = "", account: String = "", time: Long = 0): PendingIntent {
    val intent = when (action) {
      "inbox" -> LavandeNotificationOpen.inboxIntent(context)
      "thread" -> LavandeNotificationOpen.mailIntent(context, account, "", id)
      "compose", "agenda", "event", "create" -> LavandeNotificationOpen.widgetIntent(context, action, id, time)
      else -> error("Unknown widget action: $action")
    }
    // PendingIntent identity ignores extras. Keep row identifiers out of the visible category.
    val key = "$action:${account.length}:$account:$id:$time"
    intent.addCategory("mail.lavande.app.widget." + UUID.nameUUIDFromBytes(key.toByteArray()))
    return PendingIntent.getActivity(
      context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }
}

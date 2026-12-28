package mail.lavande.app

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import org.json.JSONException
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

abstract class LavandeHomeWidget : AppWidgetProvider() {
  abstract fun refreshWidgets(context: Context)

  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) = refreshWidgets(context)

  override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) =
    refreshWidgets(context)
}

internal fun updateWidgets(context: Context, provider: Class<*>, render: (Boolean) -> RemoteViews): Boolean {
  val manager = AppWidgetManager.getInstance(context)
  val ids = manager.getAppWidgetIds(ComponentName(context, provider))
  if (ids.isEmpty()) return false
  val compact by lazy { render(false) }
  val wide by lazy { render(true) }
  val landscape = context.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE
  for (id in ids) {
    val options = manager.getAppWidgetOptions(id)
    val views = if (Build.VERSION.SDK_INT >= 31 && options.containsKey(AppWidgetManager.OPTION_APPWIDGET_SIZES)) {
      RemoteViews(mapOf(SizeF(100f, 100f) to compact, SizeF(260f, 136f) to wide))
    } else {
      val width = options.getInt(if (landscape) AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH else AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
      val height = options.getInt(if (landscape) AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT else AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
      if (width >= 260 && height >= 136) wide else compact
    }
    manager.updateAppWidget(id, views)
  }
  return true
}

internal fun stored(raw: String): JSONObject? {
  if (raw.isBlank()) return null
  return try {
    JSONObject(raw)
  } catch (e: JSONException) {
    android.util.Log.e("LavandeSync", "Résumé widget illisible")
    null
  }
}

internal fun JSONObject.objects(key: String): List<JSONObject> {
  val array = optJSONArray(key) ?: return emptyList()
  return (0 until array.length()).mapNotNull { array.optJSONObject(it) }
}

internal fun format(seconds: Long, pattern: String = "HH:mm"): String =
  if (seconds <= 0) "" else SimpleDateFormat(pattern, Locale.FRANCE).format(Date(seconds * 1000))

internal fun RemoteViews.visible(id: Int, show: Boolean) = setViewVisibility(id, if (show) View.VISIBLE else View.GONE)

internal fun RemoteViews.rows(count: Int, badge: String) {
  visible(R.id.badge, badge.isNotBlank())
  setTextViewText(R.id.badge, badge)
  visible(R.id.empty, count == 0)
  visible(R.id.row1, count > 0)
  visible(R.id.divider, count > 1)
  visible(R.id.row2, count > 1)
}

internal fun RemoteViews.message(wide: Boolean, title: String, subtitle: String, hero: String = "") {
  if (!wide) {
    setTextViewText(R.id.hero, hero)
    setTextViewText(R.id.unit, "")
  }
  setTextViewText(R.id.title, title)
  setTextViewText(R.id.subtitle, subtitle)
}

class LavandeWidgetProvider : LavandeHomeWidget() {
  override fun refreshWidgets(context: Context) = refresh(context)

  companion object {
    fun refresh(context: Context) {
      val summary = stored(LavandeBgPrefs.summary(context)) ?: JSONObject()
      val muted = LavandeBgPrefs.muted(context)
      val accounts = summary.objects("accounts").filterNot { it.optString("id") in muted }
      val unread = accounts.sumOf { it.optInt("unread") }
      val mails = summary.objects("mails").filterNot { it.optString("account") in muted }.take(2)
      val unit = if (unread == 1) "non lu" else "non lus"
      updateWidgets(context, LavandeWidgetProvider::class.java) { wide ->
        val layout = if (wide) R.layout.lavande_mail_wide else R.layout.lavande_widget
        RemoteViews(context.packageName, layout).apply {
          setOnClickPendingIntent(R.id.widget_root, WidgetActions.open(context, "inbox"))
          if (wide) {
            setOnClickPendingIntent(R.id.create, WidgetActions.open(context, "compose"))
            rows(if (unread > 0) mails.size else 0, if (unread > 0) "$unread $unit" else "")
          }
          when {
            accounts.isEmpty() -> message(wide, "Aucun compte", "Ouvrir Lavande")
            unread == 0 -> message(wide, "Tout est lu", "À jour à " + format(summary.optLong("updated_at")), "✓")
            mails.isEmpty() -> message(wide, "$unread $unit", "Ouvrir la réception")
            wide -> mails.forEachIndexed { index, mail -> bindMail(context, mail, index == 0) }
            else -> {
              val mail = mails.first()
              setTextViewText(R.id.hero, unread.toString())
              setTextViewText(R.id.unit, unit)
              setTextViewText(R.id.title, mail.optString("from"))
              setTextViewText(R.id.subtitle, mail.optString("subject"))
            }
          }
        }
      }
    }

    private fun RemoteViews.bindMail(context: Context, mail: JSONObject, first: Boolean) {
      val sender = mail.optString("from").ifBlank { "Expéditeur inconnu" }
      val initials = sender.trim().split(Regex("\\s+")).take(2).joinToString("") { it.take(1) }.uppercase(Locale.FRANCE)
      setTextViewText(if (first) R.id.avatar1 else R.id.avatar2, initials)
      setTextViewText(if (first) R.id.title1 else R.id.title2, sender)
      setTextViewText(if (first) R.id.subtitle1 else R.id.subtitle2, mail.optString("subject").ifBlank { "(Sans objet)" })
      setTextViewText(if (first) R.id.clock1 else R.id.clock2, format(mail.optLong("date")))
      setTextViewText(if (first) R.id.account1 else R.id.account2, mail.optString("label"))
      setOnClickPendingIntent(if (first) R.id.row1 else R.id.row2,
        WidgetActions.open(context, "thread", mail.optString("id"), mail.optString("account")))
    }
  }
}

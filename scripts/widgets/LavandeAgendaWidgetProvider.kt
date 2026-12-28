package mail.lavande.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import org.json.JSONObject
import java.util.Calendar
import java.util.Locale

class LavandeAgendaWidgetProvider : LavandeHomeWidget() {
  override fun refreshWidgets(context: Context) = refresh(context)

  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action == REFRESH) refresh(context) else super.onReceive(context, intent)
  }

  override fun onDisabled(context: Context) {
    context.getSystemService(AlarmManager::class.java).cancel(alarm(context))
  }

  companion object {
    private const val REFRESH = "mail.lavande.app.AGENDA_REFRESH"

    private fun alarm(context: Context) = PendingIntent.getBroadcast(
      context, 0, Intent(context, LavandeAgendaWidgetProvider::class.java).setAction(REFRESH),
      PendingIntent.FLAG_IMMUTABLE,
    )

    fun refresh(context: Context) {
      val summary = stored(LavandeBgPrefs.agendaSummary(context))
      val now = System.currentTimeMillis() / 1000
      val day = AgendaDay(summary, now)
      val active = updateWidgets(context, LavandeAgendaWidgetProvider::class.java) { wide ->
        val layout = if (wide) R.layout.lavande_agenda_wide else R.layout.lavande_agenda_widget
        RemoteViews(context.packageName, layout).apply {
          setOnClickPendingIntent(R.id.widget_root, WidgetActions.open(context, "agenda", time = day.date))
          setTextViewText(R.id.heading, day.heading(wide))
          if (wide) {
            setOnClickPendingIntent(R.id.create, WidgetActions.open(context, "create", time = day.date))
            rows(day.events.size, day.badge)
          }
          val first = day.events.firstOrNull()
          when {
            summary == null -> message(wide, "Aucun calendrier", "Ouvrir Lavande")
            day.next == null -> message(wide, "Rien de prévu", "Ouvrir l’agenda", format(day.date, "d"))
            first == null -> {
              val date = format(day.next.optLong("start"), "EEE d MMM · HH:mm")
              message(wide, "Journée libre", if (wide) "$date · ${day.next.optString("title")}" else date, format(day.date, "d"))
            }
            wide -> day.events.forEachIndexed { index, event -> bindEvent(context, event, index == 0) }
            else -> {
              val start = first.optLong("start")
              val status = when {
                start <= now -> "Jusqu’à " + format(first.optLong("end"))
                day.tomorrow -> first.optString("calendar").ifBlank { "Demain" }
                else -> day.badge
              }
              message(false, first.optString("title"), status, if (start <= now) "En cours" else format(start))
            }
          }
        }
      }
      if (active) {
        // Une alarme non réveillante pour toutes les instances, sans permission d'alarme exacte.
        context.getSystemService(AlarmManager::class.java).set(AlarmManager.RTC, day.refreshAt * 1000, alarm(context))
      }
    }

    private fun RemoteViews.bindEvent(context: Context, event: JSONObject, first: Boolean) {
      val start = event.optLong("start")
      val color = when (event.optInt("tone") % 5) {
        2 -> R.color.lavande_widget_cal_perso
        3 -> R.color.lavande_widget_cal_clients
        else -> R.color.lavande_widget_accent
      }
      val meta = listOf("calendar", "location").filterNot { event.isNull(it) }
        .map { event.optString(it) }.filter { it.isNotBlank() }.joinToString(" · ")
      setInt(if (first) R.id.tone1 else R.id.tone2, "setBackgroundColor", context.getColor(color))
      setTextViewText(if (first) R.id.start1 else R.id.start2, format(start))
      setTextViewText(if (first) R.id.end1 else R.id.end2, format(event.optLong("end")))
      setTextViewText(if (first) R.id.title1 else R.id.title2, event.optString("title"))
      setTextViewText(if (first) R.id.subtitle1 else R.id.subtitle2, meta)
      setOnClickPendingIntent(if (first) R.id.row1 else R.id.row2,
        WidgetActions.open(context, "event", event.optString("id"), time = start))
    }
  }
}

internal class AgendaDay(summary: JSONObject?, now: Long) {
  private val calendar = Calendar.getInstance().apply {
    timeInMillis = now * 1000
    set(Calendar.HOUR_OF_DAY, 0)
    set(Calendar.MINUTE, 0)
    set(Calendar.SECOND, 0)
    set(Calendar.MILLISECOND, 0)
    add(Calendar.DAY_OF_MONTH, 1)
  }
  private val midnight = calendar.timeInMillis / 1000
  private val following = calendar.apply { add(Calendar.DAY_OF_MONTH, 1) }.timeInMillis / 1000
  private val upcoming = when {
    summary == null -> emptyList()
    summary.has("upcoming") -> summary.objects("upcoming")
    else -> (summary.objects("today") + listOfNotNull(summary.optJSONObject("next")))
      .distinctBy { it.optString("id") to it.optLong("start") }
  }.filter { it.optLong("end") > now }.sortedBy { it.optLong("start") }
  val next = upcoming.firstOrNull()
  val tomorrow = next != null && next.optLong("start") >= midnight
  val date = if (tomorrow) midnight else now
  val events = upcoming.takeWhile { it.optLong("start") < (if (tomorrow) following else midnight) }.take(2)
  private val start = next?.optLong("start") ?: midnight
  private val minutes = (start - now + 59) / 60
  val badge = when {
    tomorrow || next == null -> ""
    start <= now -> "En cours"
    minutes < 60 -> "Dans $minutes min"
    else -> "Dans ${minutes / 60} h " + (minutes % 60).toString().padStart(2, '0')
  }
  val refreshAt = when {
    next == null || tomorrow -> midnight
    start <= now -> minOf(midnight, next.optLong("end"))
    else -> minOf(start, now + 300)
  }

  fun heading(wide: Boolean): String {
    if (tomorrow) return if (wide) "Demain · " + format(date, "d MMM") else "Demain"
    return format(date, if (wide) "EEEE d MMM" else "EEE d MMM").replaceFirstChar { it.titlecase(Locale.FRANCE) }
  }
}

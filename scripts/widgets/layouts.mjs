const ns = 'xmlns:android="http://schemas.android.com/apk/res/android"';
const fill = 'android:layout_width="match_parent"';
const wrap = 'android:layout_height="wrap_content"';
const stretch = 'android:layout_weight="1"';
const flex = `android:layout_width="0dp" ${stretch}`;
const flexibleHeight = `android:layout_height="0dp" ${stretch}`;
const natural = 'android:layout_width="wrap_content"';
const center = 'android:gravity="center_vertical"';
const column = 'android:orientation="vertical"';
const square = (size) => `android:layout_width="${size}dp" android:layout_height="${size}dp"`;

function text(id, size, color = 'ink', value = '', attrs = fill) {
  return `<TextView android:id="@+id/${id}" ${attrs} ${wrap}
    android:text="${value}" android:textSize="${size}sp" android:textColor="@color/lavande_widget_${color}"
    android:fontFamily="sans-serif-medium" android:maxLines="1" android:ellipsize="end" android:includeFontPadding="false" />`;
}

const pill = 'android:background="@drawable/lavande_pill" android:paddingHorizontal="8dp" android:paddingVertical="4dp"';
const root = `<LinearLayout ${ns} android:id="@+id/widget_root" ${fill} android:layout_height="match_parent"
  ${column} android:background="@drawable/lavande_widget_bg"`;

function header(agenda, wide, title) {
  return `<LinearLayout ${fill} ${wrap} ${center}>
    <ImageView ${square(20)} android:src="@drawable/lavande_${agenda ? 'calendar' : 'mail'}" android:layout_marginEnd="7dp" />
    ${text('heading', wide ? 16 : 13, wide ? 'ink' : 'accent_ink', title, flex)}
    ${wide ? `${text('badge', 12, 'accent_ink', '', `${natural} ${pill} android:layout_marginEnd="8dp" android:maxWidth="104dp"`)}
    <ImageView android:id="@+id/create" ${square(48)} android:padding="13dp" android:background="@drawable/lavande_action"
      android:src="@drawable/lavande_${agenda ? 'plus' : 'pen'}" android:contentDescription="${agenda ? 'Créer un événement' : 'Écrire un mail'}" />` : ''}
  </LinearLayout>`;
}

function dateBadge(id) {
  return text(id, 12, 'accent_ink', '', `${natural} ${pill} android:visibility="gone" android:layout_marginEnd="8dp"`);
}

function freeDay(wide) {
  return `${root} android:paddingHorizontal="14dp" android:paddingTop="${wide ? 5 : 12}dp" android:paddingBottom="10dp">
  ${header(true, wide, 'Agenda')}
  <LinearLayout ${fill} ${flexibleHeight} ${center}>
    ${text('day_number', 54, 'ink', '', `${natural} android:autoSizeTextType="uniform" android:autoSizeMinTextSize="20sp" android:autoSizeMaxTextSize="54sp"`)}
    ${text('month', wide ? 25 : 21, 'accent_ink', '', `${flex} android:layout_marginStart="6dp" android:autoSizeTextType="uniform" android:autoSizeMinTextSize="12sp" android:autoSizeMaxTextSize="${wide ? 25 : 21}sp"`)}
  </LinearLayout>
  ${wide ? `<ImageView ${fill} android:layout_height="1dp" android:background="@color/lavande_widget_line" />` : ''}
  <LinearLayout android:id="@+id/free_footer" ${fill} ${wrap} ${center} android:paddingTop="${wide ? 7 : 2}dp">
    <LinearLayout ${flex} ${wrap} ${column}>
      ${text('title', 15)}${text('subtitle', 12, 'ink_soft', '', `${fill} android:layout_marginTop="2dp"`)}
    </LinearLayout>
    ${wide ? dateBadge('next_date') : ''}
  </LinearLayout>
</LinearLayout>`;
}

function compact(agenda, preview = false) {
  const sample = (mail, event) => preview ? (agenda ? event : mail) : '';
  return `${root} android:padding="12dp">
  ${header(agenda, false, agenda ? sample('', 'Mar. 12 mai') || 'Agenda' : 'Réception')}
  <LinearLayout ${fill} ${flexibleHeight} ${center}>
    ${text('hero', agenda ? 38 : 46, 'ink', sample('7', '10:30'), `${agenda ? flex : natural} android:autoSizeTextType="uniform" android:autoSizeMinTextSize="14sp" android:autoSizeMaxTextSize="${agenda ? 38 : 46}sp" android:autoSizeStepGranularity="2sp"`)}
    ${agenda ? dateBadge('unit') : text('unit', 13, 'ink_soft', sample('non lus', ''), `${natural} android:layout_marginStart="6dp"`)}
  </LinearLayout>
  ${text('title', 15, 'ink', sample('Camille Roy', 'Point équipe'))}
  ${text('subtitle', 13, agenda ? 'accent_ink' : 'ink_soft', sample('Maquettes du site', 'Dans 20 min'), `${fill} android:layout_marginTop="2dp"`)}
</LinearLayout>`;
}

function row(n, agenda) {
  const left = agenda ? `${dateBadge(`date${n}`)}<LinearLayout android:layout_width="46dp" ${wrap} ${column}>
      ${text(`start${n}`, 15, 'accent_ink')}${text(`end${n}`, 12, 'ink_soft')}
    </LinearLayout>
    <ImageView android:id="@+id/tone${n}" android:layout_width="3dp" android:layout_height="34dp" android:layout_marginEnd="10dp" />`
    : text(`avatar${n}`, 14, 'accent_ink', '', 'android:layout_width="36dp" android:gravity="center" android:minHeight="36dp" android:background="@drawable/lavande_avatar" android:layout_marginEnd="10dp"');
  return `<LinearLayout android:id="@+id/row${n}" ${fill} ${flexibleHeight} ${center}>
    ${left}
    <LinearLayout ${flex} ${wrap} ${column}>
      ${text(`title${n}`, 15)}${text(`subtitle${n}`, 13, 'ink_soft')}
    </LinearLayout>
    ${agenda ? '' : `<LinearLayout ${natural} ${wrap} ${column} android:layout_marginStart="6dp">
      ${text(`clock${n}`, 12, 'accent_ink', '', `${natural} android:layout_gravity="end"`)}
      ${text(`account${n}`, 12, 'ink_soft', '', `${natural} android:layout_gravity="end" android:maxWidth="72dp"`)}
    </LinearLayout>`}
  </LinearLayout>`;
}

function wide(agenda) {
  return `${root} android:paddingLeft="16dp" android:paddingRight="12dp" android:paddingTop="6dp" android:paddingBottom="8dp">
  ${header(agenda, true, agenda ? 'Agenda' : 'Réception')}
  <LinearLayout android:id="@+id/empty" ${fill} ${flexibleHeight} ${column} ${center}>
    ${text('title', 18)}${text('subtitle', 14, 'ink_soft')}
  </LinearLayout>
  ${row(1, agenda)}
  <ImageView android:id="@+id/divider" ${fill} android:layout_height="1dp" android:background="@color/lavande_widget_line" />
  ${row(2, agenda)}
</LinearLayout>`;
}

function info(agenda) {
  const name = agenda ? 'agenda' : 'mail';
  return `<appwidget-provider ${ns}
  android:initialLayout="@layout/${agenda ? 'lavande_agenda_widget' : 'lavande_widget'}"
  android:previewLayout="@layout/lavande_${name}_preview"
  android:previewImage="@drawable/lavande_${name}_preview"
  android:description="@string/lavande_${name}_description"
  android:minWidth="110dp" android:minHeight="110dp" android:targetCellWidth="2" android:targetCellHeight="2"
  android:resizeMode="horizontal|vertical" android:widgetCategory="home_screen"
  android:updatePeriodMillis="${agenda ? 1800000 : 0}" />`;
}

function icon(path, color = 'accent_ink') {
  return `<vector ${ns} android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
  <path android:strokeColor="@color/lavande_widget_${color}" android:strokeWidth="1.9" android:strokeLineCap="round" android:strokeLineJoin="round" android:pathData="${path}" />
</vector>`;
}

function shape(color, radius) {
  return `<shape ${ns}><solid android:color="@color/lavande_widget_${color}"/><corners android:radius="${radius}dp"/></shape>`;
}

export const widgetResources = {
  'values/lavande_widget_labels.xml': `<resources>
    <string name="lavande_mail_label">Lavande · Réception</string>
    <string name="lavande_agenda_label">Lavande · Agenda</string>
    <string name="lavande_mail_description">Non lus et derniers mails. Agrandissez pour écrire un mail.</string>
    <string name="lavande_agenda_description">Prochains rendez-vous du jour ou de demain.</string>
  </resources>`,
  'xml/lavande_widget_info.xml': info(false),
  'xml/lavande_agenda_widget_info.xml': info(true),
  'layout/lavande_mail_preview.xml': compact(false, true),
  'layout/lavande_agenda_preview.xml': compact(true, true),
  'layout/lavande_widget.xml': compact(false),
  'layout/lavande_agenda_widget.xml': compact(true),
  'layout/lavande_mail_wide.xml': wide(false),
  'layout/lavande_agenda_wide.xml': wide(true),
  'layout/lavande_agenda_free.xml': freeDay(false),
  'layout/lavande_agenda_free_wide.xml': freeDay(true),
  'drawable/lavande_mail.xml': icon('M5,5H19Q22,5 22,8V16Q22,19 19,19H5Q2,19 2,16V8Q2,5 5,5ZM3,7L12,13L21,7'),
  'drawable/lavande_calendar.xml': icon('M6,5H18Q21,5 21,8V18Q21,21 18,21H6Q3,21 3,18V8Q3,5 6,5ZM7,3V7M17,3V7M3,10H21M8,15L10,17L15,13'),
  'drawable/lavande_pen.xml': icon('M4,16L16,4A2.83,2.83 0,0 1,20 8L8,20L3,21ZM14,6L18,10', 'surface'),
  'drawable/lavande_plus.xml': icon('M5,12H19M12,5V19', 'surface'),
  'drawable/lavande_action.xml': shape('accent_ink', 24),
  'drawable/lavande_avatar.xml': shape('accent_soft', 18),
  'drawable/lavande_pill.xml': shape('accent_soft', 14),
};

const action = "focus-ring inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-xl px-3 font-semibold transition-colors disabled:opacity-50";
export const primary = `${action} bg-accent text-accent-contrast hover:bg-accent/90`;
export const secondary = `${action} border border-line bg-surface text-ink hover:border-accent-ring`;
export const subtle = `${action} text-accent hover:bg-accent-soft`;
export const danger = `${action} text-red-700 hover:bg-red-500/10 dark:text-red-300`;
export const field = "focus-ring block min-h-11 w-full min-w-0 rounded-xl border border-line bg-surface px-3 py-2 text-ink";
export const card = "min-w-0 space-y-3 rounded-2xl border border-line bg-surface p-4";

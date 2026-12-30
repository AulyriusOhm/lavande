import { Check } from "lucide-react";
import type { NewTaskDraft, Task } from "@/lib/tasks";
import { sortTasks } from "@/lib/tasks";
import { NewTaskFormFields, useNewTaskForm } from "@/components/new-task-form";
import { ShimmerButton } from "@/components/ui/shimmer-button";

export type { NewTaskDraft };

export function NewTaskSheet({
  onClose,
  onCreate,
  draft,
}: {
  onClose: () => void;
  onCreate: (task: Task) => void;
  draft?: NewTaskDraft;
}) {
  const form = useNewTaskForm({
    variant: "mobile",
    draft,
    onCreate: (task) => {
      onCreate(task);
      onClose();
    },
  });

  return (
    <div className="flex h-full flex-col bg-canvas">
      <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-line" />
      <div className="flex items-center gap-2 px-4 pt-3 pb-2">
        <h2 className="text-[15px] font-bold tracking-tight text-ink">Nouvelle tâche</h2>
        <button
          type="button"
          onClick={onClose}
          className="focus-ring ml-auto inline-flex min-h-11 items-center rounded-full px-3 text-[12px] font-bold text-accent-ink"
        >
          Annuler
        </button>
      </div>

      <div className="flex-1 overflow-y-auto no-scrollbar px-4">
        <NewTaskFormFields variant="mobile" draft={draft} form={form} />
      </div>

      <div className="border-t border-line/80 px-4 py-3 glass safe-bottom sm:pb-5">
        <ShimmerButton className="w-full" onClick={form.submit} disabled={!form.valid}>
          <Check className="size-4" strokeWidth={3} />
          Créer la tâche
        </ShimmerButton>
      </div>
    </div>
  );
}

export function createTask(tasks: Task[], task: Task) {
  return sortTasks([task, ...tasks]);
}

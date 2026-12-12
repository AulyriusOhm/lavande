import { lazy, Suspense, type ComponentProps } from "react";

const Editor = lazy(() => import("./rich-editor").then(({ RichEditor }) => ({ default: RichEditor })));

export function RichEditor(props: ComponentProps<typeof Editor>) {
  return (
    <Suspense fallback={<div role="status" style={{ minHeight: props.minHeight }}>Chargement de l’éditeur…</div>}>
      <Editor {...props} />
    </Suspense>
  );
}

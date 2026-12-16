import { useLayoutEffect, useRef, type ReactNode } from 'react';

export function AdminDialog({
  title,
  busy,
  done,
  children,
}: {
  title: string;
  busy: boolean;
  done: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // Keep one-time secrets and unfinished edits out of back/forward navigation.
    const clear = () => {
      element.close();
      done();
    };
    window.addEventListener('pagehide', clear);
    return () => {
      element.close();
      window.removeEventListener('pagehide', clear);
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="admin-dialog"
      aria-labelledby="dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) done();
      }}
    >
      <h2 id="dialog-title">{title}</h2>
      {children}
    </dialog>
  );
}

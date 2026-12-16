import { useEffect, useId, useRef, useState } from 'react';
import {
  ChartColumn,
  Copy,
  Ellipsis,
  KeyRound,
  Pencil,
  ShieldOff,
} from 'lucide-react';
import { labels, type Action, type Storefront } from './StorefrontCredentials';

export function NetworkActions({
  store,
  expanded,
  toggleStats,
  edit,
  changeSecret,
}: {
  store: Storefront;
  expanded: boolean;
  toggleStats: () => void;
  edit: () => void;
  changeSecret: (action: Action) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);
  const primary =
    store.status === 'active'
      ? 'rotate'
      : store.status === 'pending'
        ? 'reveal'
        : 'generate';
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copyId() {
    try {
      await navigator.clipboard.writeText(store.id);
      setCopied(true);
    } catch {
      // The editor also provides a selectable ID when clipboard access is denied.
      edit();
    }
  }

  return (
    <>
      <button
        ref={trigger}
        popoverTarget={id}
        className="quiet action-trigger"
        aria-label={'Actions for ' + store.name}
        title="Actions"
      >
        <Ellipsis size={20} aria-hidden="true" />
      </button>
      {copied && (
        <span className="copied" role="status">
          ID copied
        </span>
      )}
      <div
        popover="auto"
        id={id}
        className="action-menu"
        onBeforeToggle={(event) => {
          if (event.newState !== 'open') return;
          const rect = trigger.current!.getBoundingClientRect();
          const below = window.innerHeight - rect.bottom;
          const above = below < 240 && rect.top > below;
          const style = event.currentTarget.style;
          style.right = window.innerWidth - rect.right + 'px';
          style.top = above ? 'auto' : rect.bottom + window.scrollY + 4 + 'px';
          style.bottom = above
            ? window.innerHeight - rect.top - window.scrollY + 4 + 'px'
            : 'auto';
          style.maxHeight = Math.max(0, (above ? rect.top : below) - 12) + 'px';
        }}
        onToggle={(event) => {
          if (event.newState === 'open')
            event.currentTarget
              .querySelector('button')
              ?.focus({ preventScroll: true });
        }}
        onBlur={(event) => {
          if (
            event.relatedTarget &&
            event.relatedTarget !== trigger.current &&
            !event.currentTarget.contains(event.relatedTarget)
          )
            event.currentTarget.hidePopover();
        }}
        onClickCapture={(event) => {
          if (!(event.target as Element).closest('button')) return;
          event.currentTarget.hidePopover();
          trigger.current?.focus({ preventScroll: true });
        }}
        onKeyDown={(event) => {
          if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
          event.preventDefault();
          const items = Array.from(
            event.currentTarget.querySelectorAll('button'),
          );
          const index = items.indexOf(
            document.activeElement as HTMLButtonElement,
          );
          items[
            (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) %
              items.length
          ]?.focus();
        }}
      >
        <button onClick={edit}>
          <Pencil />
          Edit network
        </button>
        <button onClick={toggleStats}>
          <ChartColumn />
          {expanded ? 'Hide statistics' : 'View statistics'}
        </button>
        <button onClick={() => void copyId()}>
          <Copy />
          Copy network ID
        </button>
        <hr />
        <button onClick={() => changeSecret(primary)}>
          <KeyRound />
          {labels[primary]}
        </button>
        {primary !== 'generate' && (
          <button className="danger" onClick={() => changeSecret('revoke')}>
            <ShieldOff />
            {labels.revoke}
          </button>
        )}
      </div>
    </>
  );
}

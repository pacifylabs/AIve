'use client';

import type { ReactNode } from 'react';

/**
 * A button inside a form that asks first, for actions that cannot be undone or that stop work in progress. With
 * `disabled` it only shows the reason on hover, so the rule (such as "disconnect before deleting") stays visible.
 */
export function ConfirmButton({
  action,
  id,
  message,
  className,
  disabled,
  why,
  children,
}: {
  action: (data: FormData) => void | Promise<void>;
  id: string;
  message: string;
  className: string;
  disabled?: boolean;
  /** Shown as the tooltip on a disabled button. */
  why?: string;
  children: ReactNode;
}) {
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (!window.confirm(message)) event.preventDefault();
      }}
    >
      <input type="hidden" name="id" value={id} />
      <button type="submit" disabled={disabled} title={disabled ? why : undefined} className={className}>
        {children}
      </button>
    </form>
  );
}

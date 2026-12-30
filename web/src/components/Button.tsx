import type { ButtonHTMLAttributes } from 'react';

const styles = {
  primary: 'bg-action text-on-action hover:bg-action-strong',
  secondary: 'border border-field bg-surface text-ink hover:bg-subtle',
  ghost: 'text-ink hover:bg-subtle',
};

export function Button({ variant = 'primary', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof styles }) {
  return (
    <button type="button" className={`inline-flex h-10 items-center pointer-coarse:min-h-11 justify-center gap-2 rounded-md px-4 text-sm font-medium transition-colors disabled:opacity-60 ${styles[variant]} ${className}`} {...props} />
  );
}

export function IconButton({ label, className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" aria-label={label} title={label} className={`flex size-9 shrink-0 pointer-coarse:min-h-11 pointer-coarse:min-w-11 items-center justify-center rounded-md text-muted transition-colors hover:bg-subtle hover:text-ink ${className}`} {...props} />;
}

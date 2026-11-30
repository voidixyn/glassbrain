/** Controls shared by the standalone viewer and demo page shells. */
export function StepButton({ direction, label, disabled, onClick }: {
  direction: 'previous' | 'next'; label: string; disabled?: boolean; onClick: () => void;
}) {
  return <button type="button" className="page-arrow" aria-label={label} disabled={disabled} onClick={onClick}>
    {direction === 'previous' ? '‹' : '›'}
  </button>;
}

export const pageControlsCSS = `
:root {
  --ink:#0f172a; --ink2:#475569; --ink3:#64748b;
  --line:#e6eaf0; --bg:#fff; --rail:#f8fafc; --tint:#eef1f6;
  --accent:#4f46e5; --accent-soft:#eef2ff;
  color-scheme:light;
}
:root[data-theme=dark] {
  --ink:#e2e8f0; --ink2:#a3b1c6; --ink3:#7c8ba1;
  --line:#1e293b; --bg:#0f172a; --rail:#0b1222; --tint:#1a2335;
  --accent:#818cf8; --accent-soft:#1e1b4b;
  color-scheme:dark;
}
.page-dot { flex:none; width:8px; height:8px; border-radius:50%; background:var(--accent); box-shadow:0 0 0 3px var(--accent-soft); }
.page-arrow { display:grid; place-items:center; height:100%; padding:0; border:0; border-radius:8px; background:transparent;
  color:var(--ink2); font:600 18px/1 system-ui,sans-serif; cursor:pointer; }
.page-arrow:hover:not(:disabled) { background:var(--tint); color:var(--ink); }
:is(.page-arrow,.page-toggle):is(:disabled,:has(:disabled)) { opacity:.42; cursor:default; }
:is(.page-arrow,.page-toggle):focus-visible, .page-toggle:has(:focus-visible) { outline:2px solid var(--accent); outline-offset:2px; }
.page-toggle:is([aria-pressed=true],:has(:checked)) { background:var(--accent-soft); color:var(--accent); border-color:var(--accent); }
`;

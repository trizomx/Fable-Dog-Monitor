// Match the public Nezha theme: one snapshot of the whole page (including
// dialogs). Fade the old snapshot off the live new palette so controls stay usable.
let active;
let thawFrame;

export function applyAdminPalette(palette, apply, animate = false) {
  const root = document.documentElement;
  if (active?.palette === palette) return;
  if (active) {
    active.transition.skipTransition();
    active = undefined;
    root.classList.remove("admin-theme-fade", "admin-theme-live");
  }

  if (root.dataset.adminTheme === palette) {
    // The inline boot script seeds <html> before Vue can initialize <body>.
    apply();
    return;
  }

  const commit = () => {
    cancelAnimationFrame(thawFrame);
    root.classList.add("admin-palette-change");
    try {
      apply();
    } finally {
      // Keep old hover/button transitions disabled through the new palette's
      // first paint. Normal hover/focus animations then resume automatically.
      thawFrame = requestAnimationFrame(() => {
        thawFrame = requestAnimationFrame(() => root.classList.remove("admin-palette-change"));
      });
    }
  };
  if (!animate || document.hidden || document.getElementById("loading") ||
      !document.startViewTransition || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    commit();
    return;
  }

  const request = { palette };
  root.classList.add("admin-theme-fade");
  active = request;
  try {
    const transition = document.startViewTransition(() => {
      // A skipped transition still calls its update callback: latest intent wins.
      if (active !== request) return;
      root.classList.add("admin-theme-live");
      commit();
    });
    request.transition = transition;
    void transition.ready.catch(() => {}); // Skipped snapshots reject ready.
    const finish = () => {
      if (active !== request) return;
      active = undefined;
      root.classList.remove("admin-theme-fade", "admin-theme-live");
    };
    void transition.finished.then(finish, finish);
  } catch {
    active = undefined;
    root.classList.remove("admin-theme-fade", "admin-theme-live");
    commit();
  }
}

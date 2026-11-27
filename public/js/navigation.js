(() => {
  const sidebar = document.getElementById("app-sidebar");
  const backdrop = document.getElementById("app-sidebar-backdrop");
  const mobileToggle = document.getElementById("mobile-sidebar-toggle");
  const desktopToggle = document.getElementById("desktop-sidebar-toggle");
  if (!sidebar || !backdrop || !mobileToggle || !desktopToggle) return;

  const desktop = window.matchMedia("(min-width: 1024px)");
  let previousFocus = null;
  let previousBodyOverflow = "";

  function setMobileOpen(open) {
    sidebar.classList.toggle("is-open", open);
    sidebar.toggleAttribute("inert", !desktop.matches && !open);
    backdrop.hidden = !open;
    mobileToggle.setAttribute("aria-expanded", String(open));
    if (open) {
      previousFocus = document.activeElement;
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
      const firstLink = sidebar.querySelector("a[href], button:not([disabled])");
      if (firstLink) firstLink.focus();
    } else {
      document.body.style.overflow = previousBodyOverflow;
      if (previousFocus && typeof previousFocus.focus === "function") previousFocus.focus();
    }
  }

  function setDesktopCollapsed(collapsed, persist) {
    document.documentElement.dataset.sidebarCollapsed = String(collapsed);
    desktopToggle.setAttribute("aria-expanded", String(!collapsed));
    desktopToggle.textContent = collapsed ? "Show navigation" : "Collapse navigation";
    if (persist) {
      try {
        localStorage.setItem("kitchain.sidebar.collapsed", String(collapsed));
      } catch {}
    }
  }

  mobileToggle.addEventListener("click", () => setMobileOpen(true));
  backdrop.addEventListener("click", () => setMobileOpen(false));
  desktopToggle.addEventListener("click", () => {
    setDesktopCollapsed(document.documentElement.dataset.sidebarCollapsed !== "true", true);
  });

  sidebar.addEventListener("click", (event) => {
    if (!desktop.matches && event.target.closest("a[href]")) setMobileOpen(false);
  });

  document.addEventListener("keydown", (event) => {
    if (desktop.matches || !sidebar.classList.contains("is-open")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setMobileOpen(false);
      return;
    }
    if (event.key !== "Tab") return;

    const focusable = [...sidebar.querySelectorAll('a[href], button:not([disabled]), input:not([type="hidden"]):not([disabled])')]
      .filter((element) => element.getClientRects().length > 0);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  function updateViewport() {
    if (desktop.matches) {
      sidebar.classList.remove("is-open");
      sidebar.removeAttribute("inert");
      backdrop.hidden = true;
      document.body.style.overflow = previousBodyOverflow;
      mobileToggle.setAttribute("aria-expanded", "false");
      setDesktopCollapsed(document.documentElement.dataset.sidebarCollapsed === "true", false);
    } else {
      setMobileOpen(false);
      sidebar.setAttribute("inert", "");
    }
  }

  if (typeof desktop.addEventListener === "function") {
    desktop.addEventListener("change", updateViewport);
  } else {
    desktop.addListener(updateViewport);
  }
  updateViewport();
})();

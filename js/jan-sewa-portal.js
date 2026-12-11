/* APNA KAAJ — Jan Sewa portal. Only published, source-checked notices are displayed. */
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[character]));
  const safeUrl = value => {
    try {
      const url = new URL(value);
      return ["https:", "http:"].includes(url.protocol) ? url.href : "";
    } catch {
      return "";
    }
  };
  const dateLabel = value => {
    if (!value) return "";
    const date = new Date(value + (String(value).length === 10 ? "T00:00:00" : ""));
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-IN", {
      day: "numeric", month: "short", year: "numeric"
    });
  };
  const categorySlugs = {
    "Latest Jobs": "latest-jobs",
    Results: "results",
    "Admit Cards": "admit-cards",
    "Answer Keys": "answer-keys",
    Admissions: "admissions",
    "Online Services": "online-services"
  };
  const visibleCount = 5;

  const lifecycleLabel = notice => {
    const labels = {
      active: "Active",
      expired: "Expired",
      withdrawn: "Withdrawn"
    };
    const lifecycleStatus = labels[notice.lifecycleStatus];
    const badges = lifecycleStatus
      ? `<span class="jk-lifecycle-label jk-lifecycle-${esc(notice.lifecycleStatus)}">${esc(lifecycleStatus)}</span>`
      : "";
    const corrected = notice.hasCorrections === true
      ? '<span class="jk-lifecycle-label jk-lifecycle-corrected">Corrected</span>'
      : "";
    return badges || corrected
      ? `<span class="jk-lifecycle-badges">${badges}${corrected}</span>`
      : "";
  };

  const renderNotice = notice => {
    const id = String(notice.id || "").trim();
    const officialUrl = safeUrl(notice.officialUrl);
    const destination = id ? `notice.html?id=${encodeURIComponent(id)}` : officialUrl;
    const target = id ? "" : ' target="_blank" rel="noopener noreferrer"';
    const title = esc(notice.title || "Notification");
    const dates = [
      notice.publishedAt ? `Published: ${dateLabel(notice.publishedAt)}` : "",
      notice.lastDate ? `Last date: ${dateLabel(notice.lastDate)}` : "",
      notice.updatedAt && notice.updatedAt !== notice.publishedAt ? `Updated: ${dateLabel(notice.updatedAt)}` : ""
    ].filter(Boolean);

    return `<li>${destination ? `<a href="${esc(destination)}"${target}>${title}</a>` : title}${lifecycleLabel(notice)}${dates.map(date => `<small>${esc(date)}</small>`).join("")}</li>`;
  };

  const renderCategory = (section, notices, error) => {
    const list = $(".jk-board-list", section);
    const button = $(".jk-view-more", section);
    const feedback = $(".jk-board-feedback", section);
    const expanded = button.dataset.expanded === "true";
    const rows = notices.slice(0, expanded ? notices.length : visibleCount);

    if (error) {
      list.innerHTML = '<li class="jk-board-empty">Updates could not be loaded. Please try again later.</li>';
    } else if (notices.length) {
      list.innerHTML = rows.map(renderNotice).join("");
    } else {
      list.innerHTML = '<li class="jk-board-empty">No latest updates available.</li>';
    }

    button.dataset.expanded = String(expanded);
    button.setAttribute("aria-expanded", String(expanded));
    button.innerHTML = expanded ? 'Show Less <span aria-hidden="true">↑</span>' : 'View More <span aria-hidden="true">→</span>';
    feedback.textContent = expanded && notices.length <= visibleCount && !error
      ? "No additional verified updates available."
      : "";
  };

  const init = async () => {
    const sections = [...document.querySelectorAll("[data-jk-category]")];
    if (!sections.length) return;
    const stateBySection = new Map(sections.map(section => [section, { notices: [], error: false }]));

    sections.forEach(section => {
      const button = $(".jk-view-more", section);
      button.addEventListener("click", () => {
        button.dataset.expanded = String(button.dataset.expanded !== "true");
        const state = stateBySection.get(section);
        renderCategory(section, state.notices, state.error);
      });
    });

    try {
      const response = await fetch("../data/jan-sewa-notices.json", { cache: "no-store" });
      if (!response.ok) throw new Error(`Notice data request failed (${response.status})`);
      const data = await response.json();
      const notices = Array.isArray(data.notices) ? data.notices : [];

      sections.forEach(section => {
        const category = categorySlugs[section.dataset.jkCategory];
        const rows = notices
          .filter(notice => notice
            && notice.status === "published"
            && notice.verificationStatus === "approved"
            && notice.category === category)
          .sort((a, b) => new Date(b.publishedAt || b.updatedAt || 0) - new Date(a.publishedAt || a.updatedAt || 0));
        stateBySection.set(section, { notices: rows, error: false });
        renderCategory(section, rows, false);
      });
    } catch (error) {
      console.error("Jan Sewa notice data could not be loaded:", error);
      sections.forEach(section => {
        stateBySection.set(section, { notices: [], error: true });
        renderCategory(section, [], true);
      });
    }
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();

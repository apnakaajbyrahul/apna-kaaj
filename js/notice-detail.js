(() => {
  const el = document.querySelector("#jk-detail"); if (!el) return;
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const url = v => { try { const u = new URL(v); return ["https:","http:"].includes(u.protocol) ? u.href : ""; } catch { return ""; } };
  const date = v => { if (!v) return "Not specified"; const d = new Date(v + (String(v).length === 10 ? "T00:00:00" : "")); return Number.isNaN(d.getTime()) ? "Not specified" : d.toLocaleDateString("en-IN",{day:"numeric",month:"long",year:"numeric"}); };
  const categoryLabels = {"latest-jobs":"Latest Jobs",results:"Results","admit-cards":"Admit Cards","answer-keys":"Answer Keys",admissions:"Admissions","online-services":"Online Services"};
  (async () => {
    try {
      const id = new URLSearchParams(location.search).get("id"); if (!id) throw new Error("Missing notification ID");
      const res = await fetch("../data/jan-sewa-notices.json",{cache:"no-store"}); if (!res.ok) throw new Error("Data unavailable");
      const data = await res.json(); const n = (data.notices || []).find(x => x.id === id && x.status === "published" && x.verificationStatus === "approved"); if (!n) throw new Error("This notification is not currently available");
      const official = url(n.officialUrl), apply = url(n.applyUrl), notification = url(n.notificationUrl);
      const fields = [["Department",n.department],["Post / Exam",n.postName],["Qualification",n.qualification],["Total vacancies",n.vacancies],["Published",date(n.publishedAt)],["Application start",date(n.startDate)],["Last date",date(n.lastDate)],["Exam date",date(n.examDate)],["Application fee",n.fee],["Last verified",date(n.verifiedAt)],["Last updated",date(n.updatedAt)]];
      const section = (title, value) => value ? `<h3>${title}</h3><p>${esc(value)}</p>` : "";
      el.innerHTML = `<span class="jk-notice-category">${esc(categoryLabels[n.category] || n.category)}</span><h2>${esc(n.title)}</h2><p>${esc(n.summary || "Read the information below and confirm all details in the official notification.")}</p><div class="jk-detail-grid">${fields.filter(x=>x[1]).map(x=>`<div class="jk-detail-field"><small>${esc(x[0])}</small><strong>${esc(x[1])}</strong></div>`).join("")}</div>${section("Eligibility",n.eligibility)}${section("Selection process",n.selectionProcess)}${section("Important instructions",n.instructions)}${section("Source",n.sourceName)}<div class="jk-detail-actions">${official?`<a href="${esc(official)}" target="_blank" rel="noopener noreferrer">Official website ↗</a>`:""}${notification?`<a class="secondary" href="${esc(notification)}" target="_blank" rel="noopener noreferrer">Official notification ↗</a>`:""}${apply?`<a href="${esc(apply)}" target="_blank" rel="noopener noreferrer">Apply online ↗</a>`:""}</div><p style="margin-top:20px;font-size:.73rem">Information last reviewed: ${date(n.verifiedAt)}. The issuing authority's notice takes precedence if any detail differs.</p>`;
    } catch (e) {
      el.innerHTML = `<div class="jk-empty"><span>!</span><h3>Notification not available</h3><p>${esc(e.message)}. It may have been removed or may not have passed verification yet.</p><a class="jk-secondary-light" href="jan-sewa-kendra.html">Return to Jan Sewa Kendra</a></div>`;
    }
  })();
})();

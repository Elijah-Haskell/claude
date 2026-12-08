// The client's questionnaire: /portal.html#<link key>.
// The key stays in the URL fragment (browsers never send it to the server or in Referer headers)
// and travels to the API in the X-Portal-Token header. Screens: welcome (with the contents and the
// privacy note), one step per section, a review page, and Submit.

import { h, replace } from "../dom.js";
import { icon } from "../ui/icons.js";
import { frame, show } from "../public/common.js";
import { sectionForm, summary, visibleSections, sectionState } from "./form.js";

const KIND = { kind: "Estate planning questionnaire" };
const token = decodeURIComponent(location.hash.slice(1)).trim();
let view = null;
let step = "welcome"; // "welcome" | section id | "review" | "done"

async function call(method, path, body, extraHeaders = {}) {
  let res;
  const headers = { Accept: "application/json", "X-Portal-Token": token, ...extraHeaders };
  if (method !== "GET") headers["X-Requested-With"] = "lawdesk";
  if (body !== undefined && !(body instanceof Blob)) headers["Content-Type"] = "application/json";
  try {
    res = await fetch("/api/estate/portal" + path, { method, headers, credentials: "omit", cache: "no-store", body: body === undefined ? undefined : body instanceof Blob ? body : JSON.stringify(body) });
  } catch {
    throw new Error("We couldn't reach the server. Check your connection and try again. Your earlier answers are saved.");
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* not JSON */
  }
  if (!res.ok) throw Object.assign(new Error((data && data.error) || `Something went wrong (${res.status})`), { status: res.status });
  return data;
}

const adapter = {
  saveAnswers: (values) => call("PUT", "/answers", { values }),
  addItem: (key, clientId, item) => call("POST", `/groups/${encodeURIComponent(key)}`, { clientId, item }),
  updateItem: (key, id, item) => call("PATCH", `/groups/${encodeURIComponent(key)}/${id}`, { item }),
  removeItem: (key, id) => call("DELETE", `/groups/${encodeURIComponent(key)}/${id}`),
  upload: (file, fields) => call("POST", `/upload?name=${encodeURIComponent(file.name)}&kind=${encodeURIComponent(fields.kind)}&title=${encodeURIComponent(fields.title)}`, file, { "Content-Type": "application/octet-stream" }),
  reload: () => call("GET", ""),
};

const names = () => view.clients.map((c) => c.firstName).join(" and ");
const steps = () => visibleSections(view).map((s) => s.id);

function go(next) {
  step = next;
  sessionStorage.setItem("portal-step", next);
  draw();
  window.scrollTo({ top: 0 });
  document.querySelector(".public-card h1, .public-card h2")?.focus?.({ preventScroll: true });
}

function progressBar() {
  const p = view.state.percent;
  return h(
    "div.portal-progress",
    h("div.portal-progress-bar", { role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(p), "aria-label": "How much is answered" }, h("span.portal-progress-fill", { style: { width: p + "%" } })),
    h("span.portal-progress-text", `${p}% answered`),
  );
}

function privacyNote() {
  return h(
    "div.portal-privacy",
    h("h2", icon("shield-check", { size: 18 }), "Your privacy"),
    h(
      "ul",
      h("li", `Your answers go only to ${view.firmName || "your lawyer's firm"}. Your link is personal to you, so please don't forward it.`),
      h("li", "Social Security numbers are stored encrypted. Once saved, this questionnaire only ever shows the last four digits."),
      h("li", "Please don't type passwords or full account numbers. The last four digits of an account are enough."),
      h("li", "This questionnaire only collects information for your lawyer. It isn't legal advice and doesn't create any documents by itself."),
    ),
  );
}

function welcome() {
  const st = view.state;
  const started = st.done > 0;
  const contents = h(
    "ol.portal-contents",
    visibleSections(view).map((s) => {
      const ss = sectionState(view, s.id);
      return h(
        "li",
        h(
          "button.portal-toc-item" + (ss.complete ? ".is-done" : ""),
          { type: "button", onclick: () => go(s.id) },
          h("span.portal-toc-mark", { "aria-hidden": "true" }, ss.complete ? icon("check", { size: 14 }) : ""),
          h("span.portal-toc-title", s.title),
          h("span.portal-toc-count", ss.complete ? "Done" : ss.done ? `${ss.done} of ${ss.total}` : ""),
        ),
      );
    }),
  );
  const firstOpen = steps().find((id) => !sectionState(view, id).complete) || steps()[0];
  return frame(
    view.firmName,
    KIND,
    h("h1", { tabindex: "-1" }, started ? `Welcome back, ${names()}` : `Hello, ${names()}`),
    h(
      "p.public-lead",
      view.household.submittedAt
        ? "You've sent your answers to the firm. You can still come back and update them at any time."
        : "These questions help us prepare your estate plan. Answer what you can. Everything saves as you go, so you can stop and come back with this same link.",
    ),
    progressBar(),
    h("div.portal-actions", h("button.btn.primary.large", { type: "button", onclick: () => go(firstOpen) }, h("span.btn-label", started ? "Continue where you left off" : "Start"), icon("arrow-right", { size: 16 })), h("button.btn.large", { type: "button", onclick: () => go("review") }, h("span.btn-label", "Review and send"))),
    h("h2.portal-subhead", "Sections"),
    contents,
    privacyNote(),
    view.linkExpires ? h("p.public-fine", `This link works until ${new Date(view.linkExpires).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}. If it stops working, ask the firm for a new one.`) : null,
  );
}

function sectionStep(id) {
  const list = steps();
  const i = list.indexOf(id);
  const s = view.questionnaire.sections.find((x) => x.id === id);
  const counter = h("span.portal-step-count");
  const updateCounter = () => {
    const ss = sectionState(view, id);
    replace(counter, ss.complete ? [icon("circle-check", { size: 14 }), " Section complete"] : `${ss.done} of ${ss.total} answered`);
  };
  updateCounter();
  const top = h("div.portal-top");
  const drawTop = () => replace(top, h("button.btn.small.ghost", { type: "button", onclick: () => go("welcome") }, icon("layout-grid", { size: 14 }), h("span.btn-label", "All sections")), progressBar());
  drawTop();
  const form = sectionForm(view, id, adapter, {
    hideIntro: false,
    onView: (v) => {
      view = v;
      updateCounter();
      drawTop();
    },
  });
  const prev = list[i - 1];
  const next = list[i + 1];
  return frame(
    view.firmName,
    KIND,
    top,
    h("p.portal-eyebrow", `Step ${i + 1} of ${list.length}`),
    h("h1", { tabindex: "-1" }, s.title),
    counter,
    form,
    h(
      "nav.portal-nav",
      { "aria-label": "Steps" },
      prev ? h("button.btn", { type: "button", onclick: () => go(prev) }, icon("chevron-left", { size: 16 }), h("span.btn-label", "Back")) : h("span"),
      h("button.btn.primary", { type: "button", onclick: () => go(next || "review") }, h("span.btn-label", next ? "Save and continue" : "Review my answers"), icon("arrow-right", { size: 16 })),
    ),
  );
}

function review() {
  const st = view.state;
  const err = h("p.error-text", { role: "alert" });
  const submit = h(
    "button.btn.primary.large.public-cta",
    {
      type: "button",
      onclick: async () => {
        submit.disabled = true;
        try {
          view = await call("POST", "/submit");
          go("done");
        } catch (x) {
          err.textContent = x.message;
          submit.disabled = false;
        }
      },
    },
    icon("send", { size: 16 }),
    h("span.btn-label", view.household.submittedAt ? "Send my updated answers" : "Send to the firm"),
  );
  return frame(
    view.firmName,
    KIND,
    h("div.portal-top", h("button.btn.small.ghost", { type: "button", onclick: () => go("welcome") }, icon("layout-grid", { size: 14 }), h("span.btn-label", "All sections")), progressBar()),
    h("h1", { tabindex: "-1" }, "Review your answers"),
    h("p.public-lead", "Check that everything looks right. You can edit any section. Blank answers are fine; your lawyer will go over anything that's missing with you."),
    st.missingRequired ? h("div.portal-warn", icon("triangle-alert", { size: 16 }), h("span", `${st.missingRequired} important ${st.missingRequired === 1 ? "answer is" : "answers are"} still blank (marked "Needed"). You can send now and fill them in later.`)) : null,
    h("div.portal-summary", summary(view, { onEdit: (id) => go(id) })),
    h("div.portal-submit", h("p", "When you send, the firm is told your questionnaire is ready. You can keep updating it afterwards."), submit, err),
  );
}

function done() {
  return frame(
    view.firmName,
    { ...KIND, tone: "success" },
    h("h1", { tabindex: "-1" }, "Thank you. Your answers have been sent."),
    h("p.public-lead", `${view.firmName || "The firm"} will review them and be in touch about next steps. If something changes, you can come back to this link and update your answers.`),
    h("button.btn", { type: "button", onclick: () => go("welcome") }, h("span.btn-label", "Back to my questionnaire")),
  );
}

function draw() {
  if (step !== "welcome" && step !== "review" && step !== "done" && !steps().includes(step)) step = "welcome";
  const nodes = step === "welcome" ? welcome() : step === "review" ? review() : step === "done" ? done() : sectionStep(step);
  show(nodes);
}

async function load() {
  if (!token) return show(frame("", { ...KIND, tone: "warning" }, h("h1", "Questionnaire link not found"), h("p.public-lead", "Please open the link from the firm's email again, or ask them for a new one.")));
  try {
    view = await call("GET", "");
  } catch (err) {
    return show(frame("", { ...KIND, tone: "warning" }, h("h1", err.status === 429 ? "Please wait a few minutes" : "This link isn't working"), h("p.public-lead", err.message)));
  }
  document.title = `${view.firmName ? view.firmName + ": " : ""}Your estate planning questionnaire`;
  step = sessionStorage.getItem("portal-step") || "welcome";
  draw();
}

load();

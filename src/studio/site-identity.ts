// src/studio/site-identity.ts
//
// Bila Matata's own look, laid over the site's base styles: warm paper instead
// of cool grey, a deep forest green, a marigold that marks what matters, and
// Fraunces for headlines. Feature lists read as ruled columns, not rows of
// identical boxes; sections are numbered like chapters, and one deep green band
// breaks the page's rhythm. Last in the stylesheet, so it wins over the layers
// above it without touching what any page does.

export const IDENTITY_CSS = String.raw`
/* ── Identity ─────────────────────────────────────────────────────── */
:root {
  --bg: #f7f3ea;
  --surface: #fffdf8;
  --surface-2: #f0e9db;
  --ink: #12261e;
  --body: #34423b;
  --muted: #56635b;
  --line: #e3dac8;
  --accent: #0f5c45;
  --accent-strong: #0a4535;
  --accent-ink: #ffffff;
  --accent-soft: #e4eee7;
  --brand: #17795a;
  --mint: #a5dcc2;
  --cyan: #e9a23b;
  --sun: #e9a23b;
  --sun-soft: #fbeed6;
  --clay: #a94c26;
  --stage: #0e211a;
  --stage-card: #132b22;
  --stage-line: #24423a;
  --stage-ink: #edf2ed;
  --stage-muted: #a6b8ad;
  --pen: rgba(233, 162, 59, 0.5);
  --italic: "Bila Italic", "Bila Display", Georgia, serif;
  --display: "Bila Display", Georgia, "Times New Roman", serif;
  --shadow: 0 1px 2px rgba(20, 33, 27, 0.05), 0 18px 40px -26px rgba(20, 33, 27, 0.3);
  --glass: var(--surface);
  --glass-rim: var(--line);
  --glass-shade: 0 1px 2px rgba(20, 33, 27, 0.04), 0 18px 40px -30px rgba(20, 33, 27, 0.28);
  --glass-lift: 0 0 0 1px color-mix(in srgb, var(--brand) 30%, transparent), 0 26px 50px -30px rgba(20, 33, 27, 0.38);
  --smoke: linear-gradient(160deg, rgba(36, 66, 54, 0.66), rgba(14, 33, 26, 0.5));
  --stage-light: radial-gradient(55% 65% at 10% 0%, rgba(233, 162, 59, 0.16), transparent 70%), radial-gradient(55% 65% at 100% 100%, rgba(23, 121, 90, 0.4), transparent 70%);
}
::selection { background: var(--sun-soft); color: var(--ink); }

/* Fraunces: optical sizes do the work, so headlines are set lighter and a little looser than a bold sans. */
h1, h2, h3 { font-optical-sizing: auto; }
h1, h2 { font-weight: 560; letter-spacing: -0.025em; }
h1 { font-size: clamp(2.6rem, 6vw, 4.6rem); line-height: 1.0; }
h2 { font-size: clamp(2rem, 3.8vw, 3rem); line-height: 1.06; }
h3 { font-weight: 620; letter-spacing: -0.01em; font-size: 1.2rem; }
.hero h1 .stop { margin-left: 0; }
/* The promise, in italic, with a marigold stroke that draws in once. */
.hero h1 em { font-family: var(--italic); font-style: italic; font-weight: 520; color: var(--accent); background: linear-gradient(var(--pen), var(--pen)) no-repeat 0 88% / 100% 0.14em; animation: pen-in 1.1s 0.35s cubic-bezier(0.2, 0.7, 0.2, 1) both; }
@keyframes pen-in { from { background-size: 0 0.14em; } }
.brand { font-weight: 620; letter-spacing: -0.02em; font-size: 1.32rem; }
.logo-bg { fill: var(--accent); }
.logo-fg { fill: var(--bg); }
.logo-sun { fill: var(--sun); }

/* Paper, not blobs: the sections sit on one warm ground, a deeper sand every other one, with a fine grain. */
body { background-color: var(--bg); background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence baseFrequency='.8' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 .3 0 0 0 0 .25 0 0 0 0 .15 0 0 0 .05 0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E"); }
.band::before, .band:nth-of-type(even)::before { background: none; }
.band.alt { background: color-mix(in srgb, var(--surface-2) 55%, transparent); border-block: 1px solid var(--line); }
.reach { background: var(--surface); border-block-color: var(--line); }
.hero { background: radial-gradient(46% 62% at 88% 18%, rgba(233, 162, 59, 0.2), transparent 70%), radial-gradient(40% 50% at 0% 0%, rgba(23, 121, 90, 0.1), transparent 70%); }
.hero::before { background-image: radial-gradient(rgba(20, 33, 27, 0.12) 1px, transparent 1.3px); }

/* Sections are numbered like chapters: the label's dash becomes its number. */
main { counter-reset: chapter; }
.band .eyebrow { counter-increment: chapter; color: var(--accent); gap: 12px; }
.band .eyebrow::before { content: counter(chapter, decimal-leading-zero); width: auto; height: auto; background: none; border-radius: 0; color: var(--clay); font-family: var(--display); font-weight: 600; letter-spacing: 0; font-size: 1rem; font-variant-numeric: tabular-nums; padding-right: 12px; border-right: 1px solid var(--line); line-height: 1; }
.hero .eyebrow { color: var(--clay); }
.hero .eyebrow::before { background: var(--sun); }

/* Buttons: deep forest with a soft lift; the secondary is paper with a fine edge. */
.btn-primary { background: linear-gradient(180deg, #17795a, #0f5c45); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 1px 2px rgba(15, 92, 69, 0.3), 0 14px 28px -16px rgba(15, 92, 69, 0.7); }
.btn-primary:hover { background: linear-gradient(180deg, #13694e, #0a4535); }
.nav a.nav-cta { background: linear-gradient(180deg, #17795a, #0f5c45); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 10px 22px -14px rgba(15, 92, 69, 0.7); }
.nav a.nav-cta:hover { background: linear-gradient(180deg, #13694e, #0a4535); }
.btn-ghost, .picker-chip, .chips li, .demo-tabs button:not([aria-selected="true"]), .demo-controls button { background: var(--surface); border-color: var(--line); box-shadow: 0 1px 2px rgba(20, 33, 27, 0.04); }
.btn-ghost:hover { background: var(--sun-soft); border-color: color-mix(in srgb, var(--sun) 45%, var(--line)); }
.site-header { background: color-mix(in srgb, var(--bg) 78%, transparent); border-bottom-color: transparent; }
.site-header.is-scrolled { background: color-mix(in srgb, var(--bg) 88%, transparent); border-bottom-color: var(--line); }
@media (max-width: 900px) { .nav { background: color-mix(in srgb, var(--bg) 94%, transparent); } }
.site-footer { background: var(--surface); border-top-color: var(--line); }

/* Feature lists: ruled columns with a numbered mark, not a grid of boxes. */
.grid.three > .card:not(.work):not(.service), .grid.two:not(.work-grid) > .card:not(.work):not(.service) {
  background: none; border: 0; border-top: 1px solid var(--line); border-radius: 0; box-shadow: none; padding: 24px 4px 8px 0;
}
.grid.three, .grid.two:not(.work-grid) { gap: 8px 40px; }
.grid.three > .card .icon, .grid.two:not(.work-grid) > .card .icon { width: 40px; height: 40px; border-radius: 50%; background: var(--sun-soft); box-shadow: none; color: var(--clay); margin-bottom: 16px; }
@media (hover: hover) {
  .grid.three > .card:not(.work):not(.service):hover, .grid.two:not(.work-grid) > .card:not(.work):not(.service):hover { border-top-color: var(--accent); box-shadow: none; }
}
.card .icon { background: var(--sun-soft); box-shadow: none; color: var(--clay); }
.card li::before { border-color: var(--brand); }

/* The engine section on deep forest: the page's one dark band, so the long scroll has a turn in it. */
#zaina { background: var(--stage-light), var(--stage); color: var(--stage-muted); border: 0; }
#zaina h2, #zaina h3 { color: var(--stage-ink); }
#zaina .section-head p, #zaina .card p { color: var(--stage-muted); }
#zaina .eyebrow { color: var(--sun); }
#zaina .eyebrow::before { color: var(--sun); border-right-color: var(--stage-line); }
#zaina .grid > .card { border-top-color: var(--stage-line); }
#zaina .grid > .card .icon { background: rgba(233, 162, 59, 0.12); color: var(--sun); }
@media (hover: hover) { #zaina .grid > .card:hover { border-top-color: var(--sun); } }
#zaina .btn-primary { background: var(--sun); color: var(--ink); box-shadow: 0 14px 28px -16px rgba(233, 162, 59, 0.6); }
#zaina .btn-primary:hover { background: #f0b357; }
#zaina .btn-ghost { background: transparent; color: var(--stage-ink); border-color: var(--stage-line); box-shadow: none; }
#zaina .btn-ghost:hover { background: rgba(255, 255, 255, 0.06); }
#zaina a:not(.btn) { color: var(--sun); }

/* Steps: a large italic numeral instead of a badge, on a ruled line. */
.steps li { background: none; border: 0; border-top: 1px solid var(--line); border-radius: 0; box-shadow: none; padding: 22px 4px 4px 0; }
.steps li::before { width: auto; height: auto; display: block; border-radius: 0; background: none; box-shadow: none; color: var(--clay); font-family: var(--italic); font-style: italic; font-weight: 400; font-size: 2.6rem; line-height: 1; margin-bottom: 14px; }

/* The comparison: Zaina's column in forest tint. */
.compare thead th.us { color: var(--accent); }
.compare td.us { background: var(--accent-soft); }

/* Pricing: the recommended plan in forest, with a marigold tag. */
.plan.featured { border-color: var(--accent); background: linear-gradient(165deg, var(--accent-soft), var(--surface) 46%); box-shadow: 0 30px 60px -34px rgba(15, 92, 69, 0.5); }
.plan .price, .plan-extra .price, .card.service .from, .amount { font-weight: 600; letter-spacing: -0.02em; }

/* The dark panels share the forest stage. */
.contact { background: radial-gradient(60% 120% at 100% 0%, rgba(233, 162, 59, 0.22), transparent 62%), radial-gradient(50% 90% at 0% 100%, rgba(23, 121, 90, 0.45), transparent 65%), var(--stage); box-shadow: 0 40px 80px -48px rgba(14, 33, 26, 0.7); }
.contact h2 { color: var(--stage-ink); }
.calc-plans li.us { background: rgba(233, 162, 59, 0.14); box-shadow: inset 0 0 0 1px rgba(233, 162, 59, 0.32); }
.hero-card { background: linear-gradient(165deg, var(--sun-soft), var(--surface) 44%); box-shadow: 0 0 0 1px var(--line), 0 40px 80px -42px rgba(20, 33, 27, 0.45); }
.hero-card::before { background: none; }

/* The honest line under the engine's outcomes. */
#zaina .fine.honest { margin-top: 26px; max-width: 46em; color: var(--stage-muted); }

/* The newest guides, beside the questions: three short links, not a section of their own. */
.guides { margin-top: 36px; padding-top: 22px; border-top: 1px solid var(--line); display: grid; gap: 4px; }
.guides-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font-size: 0.8rem; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--ink); margin-bottom: 6px; }
.guides-head a { letter-spacing: 0; text-transform: none; font-weight: 600; font-size: 0.92rem; }
.post-card.post-mini, .band.alt .post-card.post-mini { background: none; border: 0; border-radius: 0; box-shadow: none; padding: 12px 0; gap: 4px; border-bottom: 1px solid var(--line); transform: none; }
.post-card.post-mini:last-child { border-bottom: 0; }
.post-card.post-mini h3 { font-size: 1.06rem; font-weight: 600; line-height: 1.3; }
.post-card.post-mini h3 a:hover { color: var(--accent); }
.post-card.post-mini .post-meta { font-size: 0.78rem; }
@media (hover: hover) { .post-card.post-mini:hover { box-shadow: none; border-color: var(--line); } }

/* The plan-by-plan table opens inside Pricing, between the plans and the Menu plan. */
#pricing .value-more { margin-top: 18px; }

/* The comparison on a phone: each need as a small card, the basic bot then Zaina, no sideways scrolling. */
@media (max-width: 640px) {
  #zaina .compare-more .compare-body { padding: 0 14px 16px; }
  #zaina .compare-more .table-scroll { overflow: visible; border: 0; background: none; box-shadow: none; }
  #zaina .compare-more table.compare { min-width: 0; }
  #zaina .compare-more .compare thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  #zaina .compare-more .compare tbody, #zaina .compare-more .compare tr, #zaina .compare-more .compare th, #zaina .compare-more .compare td { display: block; width: auto; }
  #zaina .compare-more .compare tr { margin-bottom: 12px; border: 1px solid var(--line); border-radius: 16px; overflow: hidden; background: var(--surface); }
  #zaina .compare-more .compare tbody th { padding: 14px 16px 6px; border: 0; font-family: var(--display); font-size: 1.08rem; color: var(--ink); }
  #zaina .compare-more .compare td { border: 0; padding: 6px 16px 12px; }
  #zaina .compare-more .compare td::before { display: block; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; margin-bottom: 2px; }
  #zaina .compare-more .compare td.them::before { content: "Basic bots"; color: var(--muted); }
  #zaina .compare-more .compare td.us { padding-top: 12px; padding-bottom: 14px; }
  #zaina .compare-more .compare td.us::before { content: "Zaina"; color: var(--accent); }
}

/* Our work: four compact tiles in a row on a wide screen. */
@media (min-width: 1100px) {
  .grid.two.work-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 18px; }
  .work-grid .work-stage { aspect-ratio: 4 / 3; }
}

/* A phone sees the whole hero sooner: a smaller portrait on the example card. */
@media (max-width: 640px) {
  .hero-face { width: 128px; height: 128px; }
}

/* The comparison, folded under the outcomes on the green band: a paper panel that opens in place. */
#zaina .compare-more { margin-top: 34px; background: var(--bg); border-color: transparent; color: var(--body); }
#zaina .compare-more > summary span { color: var(--ink); }
#zaina .compare-more .compare-body { padding: 0 22px 22px; }
#zaina .compare-more .compare-body > p:first-child { color: var(--muted); max-width: 46em; }
#zaina .compare-more .table-scroll { margin-top: 20px; }
#zaina .compare-more .fine a { color: var(--accent); }
#zaina .compare-more h3, #zaina .compare-more th { color: var(--ink); }

/* "All 12 features": the rest of a list, a tap away. */
details.more { margin-top: 10px; }
details.more > summary { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; list-style: none; font-weight: 650; font-size: 0.95rem; color: var(--accent); padding: 6px 0; }
details.more > summary::-webkit-details-marker { display: none; }
details.more > summary::after { content: ""; width: 7px; height: 7px; border-right: 2px solid currentColor; border-bottom: 2px solid currentColor; transform: translateY(-2px) rotate(45deg); transition: transform 0.2s ease; }
details.more[open] > summary::after { transform: translateY(2px) rotate(-135deg); }
details.more > ul { margin-top: 8px; }
.plan > ul:has(+ details.more) { flex: none; margin-bottom: 0; }
.plan details.more { flex: 1; margin-bottom: 24px; }
.plan details.more > ul { flex: none; margin: 8px 0 0; }

/* Our work on a phone: each site as a compact row, its logo tile beside the words. */
@media (max-width: 640px) {
  .card.work { display: grid; grid-template-columns: 104px minmax(0, 1fr); align-items: stretch; }
  .card.work .work-stage { aspect-ratio: auto; min-height: 100%; border-bottom: 0; border-right: 1px solid var(--line); }
  .card.work .work-live, .card.work .work-open { display: none; }
  .card.work .work-logo { max-width: 76%; max-height: 64px; }
  .card.work .work-body { padding: 14px 16px; }
  .card.work .work-body > p:not(.work-tag) { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; font-size: 0.93rem; }
}

/* ── Phones and touch screens ─────────────────────────────────────── */
/* The menu opens as a solid sheet with roomy rows, never see-through. */
@media (max-width: 900px) {
  .nav, .nav.open { background: var(--surface); -webkit-backdrop-filter: none; backdrop-filter: none; box-shadow: 0 28px 48px -28px rgba(20, 33, 27, 0.5); border-bottom: 1px solid var(--line); }
  .nav.open a:not(.btn) { min-height: 48px; display: flex; align-items: center; font-size: 1.05rem; border-radius: 12px; }
  .nav.open a.nav-cta { justify-content: center; border-radius: 999px; margin-top: 12px; }
  .nav.open a.nav-split { margin-left: 0; margin-top: 8px; border-top: 1px solid var(--line); border-radius: 0; }
  .nav.open a.nav-split::before { display: none; }
}
/* Every tap target at least 44px tall on a touch screen. */
@media (pointer: coarse) {
  .hero-ask-chip, .picker-chip, .demo-tabs button, .demo-controls button, .chips li a, .install-platforms li, .calc-presets button,
  details.more > summary, .plan-alt, .work-link, .crumbs a, .post-more, .guides-head a, .footer-cols a, .brand {
    min-height: 44px; display: inline-flex; align-items: center;
  }
  .demo-modes button { min-height: 44px; }
  .plan-alt { justify-content: center; align-self: stretch; }
  .footer-cols ul { gap: 0; }
}
/* No label smaller than 12.8px on a phone. */
@media (max-width: 760px) {
  .reach-label, .demo-plan, .demo-side, .demo h4, .tag, .post-tag, .footer-h, .compare small, .plan-col small, .guides-head,
  .plan .tag, .plan-extra .tag, .value-table thead .plan-col small, .card.service .from span { font-size: 0.8rem; }
  .work-tag { font-size: 0.8rem !important; }
  .crumbs a { padding-inline: 4px; }
  /* The industry tabs scroll sideways: a soft fade at the edge says so. */
  .demo-tabs { -webkit-mask-image: linear-gradient(90deg, #000 82%, transparent); mask-image: linear-gradient(90deg, #000 82%, transparent); padding-right: 40px; }
  .sticky-cta .btn { font-size: 0.95rem; }
}

@media (prefers-reduced-motion: reduce) { .hero h1 em { animation: none; } }
`;

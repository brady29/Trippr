import type { CheckoutMessage } from "@gadaboo/contracts";
import { DEMO_PROVIDER_NAME, type DemoSession } from "./demo";
import { money } from "./service";

/**
 * The demo provider's checkout page (BOOKING_PROVIDER=demo). It looks like a provider's page and has no card fields:
 * Confirm sends the signed webhook a real provider would. It runs inside Gadaboo's checkout sheet (a frame) or a tab.
 */

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const STYLE = `
body{font-family:system-ui,sans-serif;margin:0;background:#f6f3ec;color:#1d1b16}
main{max-width:28rem;margin:0 auto;padding:1.25rem}
.brand{font-weight:700;letter-spacing:.02em;color:#0b5e55}
.demo{background:#fff4d6;border:1px solid #e8c770;border-radius:.5rem;padding:.6rem .75rem;font-size:.85rem;margin:.75rem 0}
.card{background:#fff;border:1px solid #e2ddd2;border-radius:.75rem;padding:1rem;margin:.75rem 0}
.total{font-size:1.4rem;font-weight:700}
.muted{color:#6b665c;font-size:.85rem}
button{font:inherit;border-radius:.5rem;padding:.6rem 1rem;border:1px solid #0b5e55;cursor:pointer}
.go{background:#0b5e55;color:#fff;width:100%;margin-top:.5rem}
.stop{background:transparent;color:#0b5e55;width:100%;margin-top:.5rem}
a{color:#0b5e55}
`;

function shell(title: string, body: string, script = ""): string {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>${escape(title)}</title><style>${STYLE}</style></head>
<body><main><div class="brand">${escape(DEMO_PROVIDER_NAME)}</div>${body}</main>${script}</body></html>`;
}

/** The checkout: what is being bought, the total, Confirm and Cancel. */
export function demoCheckoutPage(session: DemoSession, actionBase: string): string {
  return shell(
    "Demo checkout",
    `<div class="demo">This is a demo checkout. There is no card and no payment, and nothing is booked for real.</div>
<div class="card"><div>${escape(session.what)}</div><div class="muted">${escape(session.offerTitle)}</div>
<p class="total">${escape(money(session.amount, session.currency))}</p>
<p class="muted">With a real provider you would pay them here, on their page. Gadaboo never sees your card.</p></div>
<form method="post" action="${escape(actionBase)}/confirm"><button class="go" type="submit">Confirm demo booking</button></form>
<form method="post" action="${escape(actionBase)}/cancel"><button class="stop" type="submit">Cancel</button></form>`,
  );
}

/** After Confirm or Cancel: the outcome, a way back, and a message to the Gadaboo page that opened it. */
export function demoDonePage(
  outcome: { status: CheckoutMessage["status"]; bookingId: string; reference: string | null; returnUrl: string },
  webOrigins: string[],
): string {
  const message: CheckoutMessage = { source: "gadaboo-checkout", status: outcome.status, bookingId: outcome.bookingId };
  const script = `<script>(function(){var m=${JSON.stringify(message).replace(/</g, "\\u003c")};var o=${JSON.stringify(webOrigins).replace(/</g, "\\u003c")};
var w=window.parent!==window?window.parent:window.opener;if(!w)return;for(var i=0;i<o.length;i++){try{w.postMessage(m,o[i])}catch(e){}}})();</script>`;
  const back = outcome.returnUrl ? `<p><a href="${escape(outcome.returnUrl)}" target="_top">Back to Gadaboo</a></p>` : "";
  const body =
    outcome.status === "confirmed"
      ? `<div class="card"><p class="total">Booked</p>${outcome.reference ? `<p>Reference <strong>${escape(outcome.reference)}</strong></p>` : ""}<p class="muted">This was a demo, so nothing was charged. You can close this.</p></div>${back}`
      : `<div class="card"><p class="total">Not booked</p><p class="muted">You cancelled, so nothing was booked. You can close this.</p></div>${back}`;
  return shell(outcome.status === "confirmed" ? "Booked" : "Not booked", body, script);
}

/** A checkout that is gone (expired, or the link was changed). */
export function demoGonePage(): string {
  return shell("Checkout expired", `<div class="card"><p class="total">This checkout has expired</p><p class="muted">Go back to Gadaboo and press Book again.</p></div>`);
}

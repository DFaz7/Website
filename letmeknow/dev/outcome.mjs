// Two outcomes of one control (dev/controls.mjs) are the same when they differ only in what is not the control's doing:
// ticking times, the order cards come in (two columns put them in another order), the update bar's offer (it arrives
// by itself), a pairing code typed by the mock, and the device's own name in a sentence (this iPad, this iPhone).
const CLOCK = /(ago|just now|updated|scanned|checking)/;
const OFFER = /^A new version is ready/;

export function normalize(o) {
  const out = { ...o };
  if (out.msgs) out.msgs = out.msgs.filter((m) => !OFFER.test(m)).map((m) => m.replace(/this (iPad|iPhone|Android phone|device)/gi, "this device")).sort();
  for (const k of ["appears", "gone"]) {
    if (out[k]) {
      out[k] = out[k].filter((l) => !CLOCK.test(l) && !OFFER.test(l)).map((l) => l.replace(/this (iPad|iPhone|Android phone|device)/gi, "this device"));
      if (!out[k].length) delete out[k];
    }
  }
  if (out.fields && out.fields["f-code"] && !["K7Q2-9XMP", "AAAA-BBBB"].includes(out.fields["f-code"])) out.fields = { ...out.fields, "f-code": "<code>" };
  return out;
}

export const sameOutcome = (a, b) => JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));

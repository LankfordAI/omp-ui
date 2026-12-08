// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { formDialogResponse, validateFormDialog } from "@omp-ui/core/form-dialog";
import { cardQuestionText, parseFormHtml, parseStreamingFormHtml, spansPlainText, trimIncompleteHtmlTail } from "./form-dialog-html";
import { svgImageSrc } from "./svg-block";

describe("parseFormHtml (issue #1271)", () => {
  it("reads a radio group with its options, defaults and host-added Other", () => {
    const parsed = parseFormHtml(
      "<p>Which store?</p>" +
        '<label><input type="radio" name="db" value="sqlite" checked> SQLite</label>' +
        '<label><input type="radio" name="db" value="pg"> Postgres</label>',
    );
    expect(parsed.intro).toBe("Which store?");
    expect(parsed.fields).toHaveLength(1);
    const group = parsed.fields[0]!;
    expect(group.kind).toBe("choice");
    if (group.kind !== "choice") return;
    expect(group.field.name).toBe("db");
    expect(group.field.multi).toBe(false);
    expect(group.field.optionValues).toEqual(["sqlite", "pg"]);
    expect(group.field.other).toBe(true);
    expect(group.options.map(o => [o.value, o.checked])).toEqual([
      ["sqlite", true],
      ["pg", false],
    ]);
  });

  it("does not add Other when the form already offers one (including 'Other (specify)')", () => {
    const parsed = parseFormHtml(
      '<label><input type="checkbox" name="env" value="docker"> docker</label>' +
        '<label><input type="checkbox" name="env" value="k8s"> k8s</label>' +
        '<label><input type="checkbox" name="env" value="other"> Other (specify)</label>',
    );
    const group = parsed.fields[0]!;
    if (group.kind !== "choice") throw new Error("expected a choice group");
    expect(group.field.other).toBe(false);
    expect(group.field.multi).toBe(true);
  });

  it("never adds Other to <select> controls and defaults single select to its first enabled option", () => {
    const parsed = parseFormHtml(
      '<label>Region <select name="region"><option value="old" disabled>Old</option><option value="us">US</option><option value="eu">EU</option></select></label>' +
        '<select name="tags" multiple><option value="a">A</option><option value="b">B</option></select>',
    );
    const [single, multi] = parsed.fields;
    if (single?.kind !== "choice" || multi?.kind !== "choice") throw new Error("expected choice groups");
    expect(single.label).toBe("Region");
    expect(single.field.select).toBe(true);
    expect(single.field.other).toBe(false);
    expect(single.options.map(o => [o.value, o.checked, o.disabled])).toEqual([
      ["old", false, true],
      ["us", true, false],
      ["eu", false, false],
    ]);
    expect(multi.field.select).toBe(true);
    expect(multi.field.multi).toBe(true);
    expect(multi.field.other).toBe(false);
  });

  it("keeps one-option groups without the free-text affordance", () => {
    const parsed = parseFormHtml('<label><input type="radio" name="pick" value="a"> A</label>');
    const group = parsed.fields[0]!;
    if (group.kind !== "choice") throw new Error("expected a choice group");
    expect(group.field.other).toBe(false);
  });

  it("keeps radio and checkbox groups separate even when they share a name", () => {
    const parsed = parseFormHtml(
      '<label><input type="radio" name="pick" value="a"> A</label>' +
        '<label><input type="radio" name="pick" value="b"> B</label>' +
        '<label><input type="checkbox" name="pick" value="x"> X</label>' +
        '<label><input type="checkbox" name="pick" value="y"> Y</label>',
    );
    expect(parsed.fields).toHaveLength(2);
    expect(parsed.fields[0]?.kind === "choice" && parsed.fields[0].field.multi).toBe(false);
    expect(parsed.fields[1]?.kind === "choice" && parsed.fields[1].field.multi).toBe(true);
    expect(parsed.fields[0]?.field.id).not.toBe(parsed.fields[1]?.field.id);
  });

  it("ignores content outside the first <form> when one exists", () => {
    const parsed = parseFormHtml(
      '<p>Outside</p><input name="outside"><form><p>Inside</p><label>Keep <input name="inside"></label></form><input name="after">',
    );
    expect(parsed.intro).toBe("Inside");
    expect(parsed.fields.map(f => f.field.name)).toEqual(["inside"]);
  });

  it("reads text inputs, constraints, <label for>, and textareas with their prefill", () => {
    const parsed = parseFormHtml(
      '<form><label for="ttl">TTL days</label><input id="ttl" type="number" name="ttl" value="30" min="1" max="90" required>' +
        '<label>Email <input type="email" name="email" placeholder="a@b.com" minlength="3" maxlength="40" pattern=".+@.+"></label>' +
        '<textarea name="notes" rows="7">\nkeep one file</textarea></form>',
    );
    const [ttl, email, notes] = parsed.fields;
    if (ttl?.kind !== "text" || email?.kind !== "text" || notes?.kind !== "text") {
      throw new Error("expected text fields");
    }
    expect(ttl.label).toBe("TTL days");
    expect(ttl.field.type).toBe("number");
    expect(ttl.field.min).toBe(1);
    expect(ttl.field.max).toBe(90);
    expect(ttl.field.required).toBe(true);
    expect(ttl.value).toBe("30");
    expect(email.field.type).toBe("email");
    expect(email.field.minLength).toBe(3);
    expect(email.field.maxLength).toBe(40);
    expect(email.field.pattern).toBe(".+@.+");
    expect(email.placeholder).toBe("a@b.com");
    expect(notes.multiline).toBe(true);
    expect(notes.rows).toBe(7);
    expect(notes.value).toBe("keep one file");
  });

  it("drops hidden, file, image, button, reset, and submit controls from the answer surface", () => {
    const parsed = parseFormHtml(
      '<input type="hidden" name="tok" value="x">' +
        '<input type="file" name="f">' +
        '<input type="image" name="img" src="x.png">' +
        '<input type="reset" name="r">' +
        '<input type="button" name="b">' +
        '<input name="why">' +
        '<input type="submit" value="send">',
    );
    expect(parsed.fields.map(f => f.field.name)).toEqual(["why"]);
  });

  it("preserves fieldsets, lists, pre blocks, and context tables in document order", () => {
    const parsed = parseFormHtml(
      `<form>
        <p>Compare options:</p>
        <table><thead><tr><th>Store</th><th>Ops</th></tr></thead><tbody><tr><td><code>sqlite</code></td><td>None</td></tr></tbody></table>
        <ul><li><strong>Fast</strong> local file</li></ul>
        <pre>SELECT 1;</pre>
        <fieldset>
          <legend>Choice</legend>
          <label><input type="radio" name="db" value="sqlite" checked> SQLite</label>
          <label><input type="radio" name="db" value="pg"> Postgres</label>
        </fieldset>
      </form>`,
    );
    expect(parsed.sections).toHaveLength(2);
    const loose = parsed.sections[0]!;
    expect(loose.blocks.map(b => b.kind)).toEqual(["text", "table", "list", "pre"]);
    const table = loose.blocks[1]!;
    expect(table.kind === "table" && table.headerRows).toBe(1);
    const fieldset = parsed.sections[1]!;
    expect(fieldset.fieldset).toBe(true);
    expect(spansPlainText(fieldset.title)).toBe("Choice");
  });

  it("strips active/network content and only admits raster base64 data URI images", () => {
    const png = "data:image/png;base64,iVBORw0KGgo=";
    const parsed = parseFormHtml(
      `<form>
        <script>window.__pwned = true;</script>
        <style>body { display: none; }</style>
        <iframe src="https://evil.example"></iframe>
        <object data="https://evil.example/x"></object>
        <embed src="https://evil.example/y">
        <img src="https://evil.example/pixel.png" alt="remote pic" onerror="alert(1)">
        <img src="data:image/svg+xml;base64,PHN2Zy8+" alt="svg data">
        <img src="${png}" alt="safe png">
        <svg aria-label="diagram"><script>alert(1)</script></svg>
        <p onclick="alert(1)">Hello</p>
        <label><input name="ok" onfocus="alert(1)"> Answer</label>
      </form>`,
    );
    expect((window as unknown as Record<string, unknown>).__pwned).toBeUndefined();
    const blocks = parsed.sections[0]!.blocks;
    const images = blocks.filter(b => b.kind === "image");
    expect(images).toEqual([
      { kind: "image", safeDataSrc: null, alt: "remote pic" },
      { kind: "image", safeDataSrc: null, alt: "svg data" },
      { kind: "image", safeDataSrc: png, alt: "safe png" },
    ]);
    const svgs = blocks.filter(b => b.kind === "svg");
    expect(svgs).toHaveLength(1);
    expect(svgs[0]!.alt).toBe("diagram");
    expect(svgs[0]!.markup).not.toMatch(/<script/i);
    expect(svgs[0]!.markup.match(/xmlns=/g)?.length ?? 0).toBe(1);
    expect(svgImageSrc(svgs[0]!.markup, "#ffffff")).toMatch(/^data:image\/svg\+xml;/);
    expect(parsed.fields.map(f => f.field.name)).toEqual(["ok"]);
  });

  it("keeps <mark> emphasis as its own style, nested inside other emphasis (omp 19.4.1)", () => {
    const parsed = parseFormHtml(
      `<form>
        <p>Review <mark>stale</mark> token</p>
        <p>a <strong>b <mark>c</mark></strong> d</p>
        <table><tr><th>Finding</th></tr><tr><td>Keep the <mark>lease</mark></td></tr></table>
        <fieldset>
          <legend>Rate the <mark>lease</mark></legend>
          <label><input type="radio" name="d" value="a"> A</label>
        </fieldset>
      </form>`,
    );
    const blocks = parsed.sections[0]!.blocks;
    expect(blocks[0]).toEqual({
      kind: "text",
      heading: false,
      spans: [
        { text: "Review " },
        { text: "stale", style: "mark" },
        { text: " token" },
      ],
    });
    expect(blocks[1]).toEqual({
      kind: "text",
      heading: false,
      spans: [
        { text: "a " },
        { text: "b ", style: "strong" },
        { text: "c", style: "mark" },
        { text: " d" },
      ],
    });
    const table = blocks[2]!;
    expect(table.kind === "table" && spansPlainText(table.rows[1]![0]!)).toBe("Keep the lease");
    const fieldset = parsed.sections[1]!;
    expect(fieldset.title).toEqual([{ text: "Rate the " }, { text: "lease", style: "mark" }]);
  });

  it("never executes form scripts and survives junk", () => {
    const parsed = parseFormHtml("<script>alert(1)</script><p>hi");
    expect(parsed.fields).toEqual([]);
    expect(parseFormHtml(undefined)).toEqual({ intro: "", sections: [], fields: [], cards: [] });
    expect(parseFormHtml("")).toEqual({ intro: "", sections: [], fields: [], cards: [] });
  });
});

describe("booldeck, mermaid, and inline svg (issue #1480)", () => {
  it("parses <booldeck> cards with deck/card labels, drops unnamed cards, merges multiple decks, and preserves prose", () => {
    const parsed = parseFormHtml(
      `<form>
        <p>Triage these findings:</p>
        <booldeck yes="Fix" no="Ignore">
          <card name="n_plus_one"><p>N+1 queries in /orders</p></card>
          <card><p>Unnamed card should be dropped</p></card>
          <card name="badge" yes="Patch" no="Defer">
            <p>Badge lags after logout</p>
            <card name="nested"><p>Nested card still parses as its own card</p></card>
            <input name="stray" value="x">
          </card>
        </booldeck>
        <booldeck>
          <card name="plain"><p>Default labels</p></card>
        </booldeck>
      </form>`,
    );
    expect(parsed.intro).toBe("Triage these findings:");
    expect(parsed.fields).toEqual([]);
    expect(parsed.cards.map(c => [c.field.name, c.field.yes, c.field.no])).toEqual([
      ["n_plus_one", "Fix", "Ignore"],
      ["badge", "Patch", "Defer"],
      ["nested", "Fix", "Ignore"],
      ["plain", "Yes", "No"],
    ]);
    expect(cardQuestionText(parsed.cards[0]!)).toBe("N+1 queries in /orders");
    // Outer card does not absorb nested card text or stray controls.
    expect(parsed.cards[1]!.blocks.map(b => b.kind)).toEqual(["text"]);
  });

  it("preserves ordinary controls inside <booldeck>/<card> when enableBooldeck is false (pre-19.4)", () => {
    const parsed = parseFormHtml(
      `<form>
        <booldeck yes="Fix" no="Ignore">
          <card name="a"><label><input name="note" value="keep"> Note</label></card>
        </booldeck>
      </form>`,
      { enableBooldeck: false },
    );
    expect(parsed.cards).toEqual([]);
    expect(parsed.fields.map(f => f.field.name)).toEqual(["note"]);
  });

  it("computes cardQuestionText skipping blank text and empty-alt media before falling back to field name", () => {
    const parsed = parseFormHtml(
      `<form>
        <booldeck>
          <card name="from_svg">
            <p>   </p>
            <svg></svg>
            <svg aria-label="Architecture diagram"><rect width="10" height="10"/></svg>
          </card>
          <card name="fallback_name">
            <svg></svg>
          </card>
        </booldeck>
      </form>`,
    );
    expect(cardQuestionText(parsed.cards[0]!)).toBe("Architecture diagram");
    expect(cardQuestionText(parsed.cards[1]!)).toBe("fallback_name");
  });

  it("parses mermaid <pre> blocks and sanitizes inline <svg> without duplicating xmlns", () => {
    const parsed = parseFormHtml(
      `<form>
        <pre class="mermaid">flowchart LR\n  A --&gt; B</pre>
        <pre><code class="language-mermaid">sequenceDiagram\n  A-&gt;&gt;B: hi</code></pre>
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" onclick="alert(1)" aria-label="Flow">
          <script>alert(1)</script>
          <foreignObject><div>evil</div></foreignObject>
          <a href="https://evil.example"><rect width="5" height="5"/></a>
          <use href="#local-def" xlink:href="javascript:alert(1)"/>
        </svg>
      </form>`,
    );
    const blocks = parsed.sections[0]!.blocks;
    expect(blocks[0]).toEqual({ kind: "mermaid", source: "flowchart LR\n  A --> B" });
    expect(blocks[1]).toEqual({ kind: "mermaid", source: "sequenceDiagram\n  A->>B: hi" });
    const svgBlock = blocks[2]!;
    expect(svgBlock.kind).toBe("svg");
    if (svgBlock.kind !== "svg") return;
    expect(svgBlock.alt).toBe("Flow");
    expect(svgBlock.markup).not.toMatch(/script|foreignObject|onclick|evil\.example|javascript:/i);
    expect(svgBlock.markup).toContain('href="#local-def"');
    expect(svgBlock.markup.match(/xmlns=/g)?.length ?? 0).toBe(1);
    const dataUri = svgImageSrc(svgBlock.markup, "#112233");
    expect(dataUri).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
  });
});

/**
 * MCP elicitation shapes (issue #1516): omp 19.4.1's `mcp/elicitation.ts` builds
 * the form for an MCP `elicitation/create` from the server's requestedSchema and
 * rides `ui.formDialog` — one whole-HTML `form` frame. The generator (verified
 * against the 19.4.1 binary) wraps every control in a `<label>`, emits single
 * selects with a leading empty em-dash option, integers as
 * `type="number" min= max=` (plain `min`/`max`, not `minlength`), and booleans
 * as a Yes/No `<select>` whose wire values are the strings "true"/"false".
 */
describe("MCP elicitation form shapes (issue #1516)", () => {
  /** Verbatim shape of omp's generator output for
   *  `{ db: string oneOf postgres|sqlite (required), seats: integer 1..10 }`. */
  const ELICITATION_HTML = `<form>
<p><strong>probe_elicit</strong> asks:</p>
<p>Pick the restore target.</p>
<label>Which database? <select name="db" required><option value="" selected>—</option><option value="postgres">Postgres</option><option value="sqlite">SQLite</option></select></label>
<label>Seats <input name="seats" type="number" min="1" max="10"></label>
</form>`;

  it("parses an elicitation form: label-wrapped controls, em-dash option, min/max", () => {
    const parsed = parseFormHtml(ELICITATION_HTML);
    expect(parsed.intro).toBe("probe_elicit asks: Pick the restore target.");
    expect(parsed.fields.map((f) => f.field.name)).toEqual(["db", "seats"]);
    const [db, seats] = parsed.fields;
    if (db?.kind !== "choice" || seats?.kind !== "text") throw new Error("expected a select + a text field");
    expect(db.label).toBe("Which database?");
    expect(db.field.select).toBe(true);
    expect(db.field.multi).toBe(false);
    expect(db.field.required).toBe(true);
    expect(db.field.other).toBe(false);
    expect(db.field.optionValues).toEqual(["", "postgres", "sqlite"]);
    // The generator pre-selects the empty em-dash placeholder; that is what
    // FormHtmlCard's initialSelections seeds, so an untouched Submit ships it.
    expect(db.options.map((o) => [o.value, o.checked])).toEqual([
      ["", true],
      ["postgres", false],
      ["sqlite", false],
    ]);
    expect(seats.label).toBe("Seats");
    expect(seats.field.type).toBe("number");
    expect(seats.field.min).toBe(1);
    expect(seats.field.max).toBe(10);
    expect(seats.field.required).toBe(false);
  });

  it("builds the elicitation answer through formDialogResponse", () => {
    const parsed = parseFormHtml(ELICITATION_HTML);
    const fields = parsed.fields.map((f) => f.field);
    expect(formDialogResponse(fields, { db: { values: ["sqlite"] }, seats: { text: "3" } })).toEqual({
      data: { db: "sqlite", seats: 3 },
    });
  });

  it("ships the untouched seeded defaults — placeholder past validate, omp's fix-loop backstops", () => {
    const parsed = parseFormHtml(ELICITATION_HTML);
    const fields = parsed.fields.map((f) => f.field);
    // Exactly what FormHtmlCard seeds on open (selected "" + empty text), so an
    // immediate Submit sends this. formFieldError does not treat a selected ""
    // as missing and `seats` is optional, so validateFormDialog passes the
    // placeholder through — deliberate: omp's server-side Ajv pass rejects it
    // and re-renders with "Please fix:" (pinned live in mcp-elicitation-live).
    const seeded = { db: { values: [""] }, seats: { text: "" } };
    expect(validateFormDialog(fields, seeded)).toEqual({});
    expect(formDialogResponse(fields, seeded)).toEqual({ data: { db: "", seats: "" } });
  });

  it("carries a boolean elicitation as the string Yes/No select values", () => {
    // omp's generator maps boolean → <select> with "true"/"false" options (plus
    // the em-dash placeholder when not required); the wire data is the string,
    // and omp's answer mapper coerces "true"/"false" back to booleans.
    const parsed = parseFormHtml(
      '<form><label>Wipe first? <select name="wipe"><option value="" selected>—</option>' +
        '<option value="true">Yes</option><option value="false">No</option></select></label></form>',
    );
    const [wipe] = parsed.fields;
    if (wipe?.kind !== "choice") throw new Error("expected a select");
    expect(wipe.field.optionValues).toEqual(["", "true", "false"]);
    expect(formDialogResponse([wipe.field], { wipe: { values: ["true"] } })).toEqual({ data: { wipe: "true" } });
  });

  it("ships a bare string for a single-option multi-select (omp wraps it server-side)", () => {
    // isArrayChoice requires >1 option, so one-option arrays answer as a scalar;
    // omp's elicitation answer mapper (verified in the 19.4.1 binary) wraps
    // non-array answers as [String(s)] for array-typed fields, so accept still
    // holds — the live round-trip is pinned by mcp-elicitation-live.
    const parsed = parseFormHtml(
      '<form><label>Tags <select name="tags" multiple><option value="a">A</option></select></label></form>',
    );
    const [tags] = parsed.fields;
    if (tags?.kind !== "choice") throw new Error("expected a select");
    expect(tags.field.multi).toBe(true);
    expect(formDialogResponse([tags.field], { tags: { values: ["a"] } })).toEqual({ data: { tags: "a" } });
  });
});

describe("trimIncompleteHtmlTail & parseStreamingFormHtml (issue #1624)", () => {
  it("strips unclosed trailing tags and incomplete entities", () => {
    expect(trimIncompleteHtmlTail('<form><p>Pick a store</p><label><input type="rad')).toBe(
      "<form><p>Pick a store</p><label>",
    );
    expect(trimIncompleteHtmlTail("<form><p>A &amp")).toBe("<form><p>A ");
    expect(trimIncompleteHtmlTail("<form><p>A &#x1f")).toBe("<form><p>A ");
  });

  it("drops an unclosed trailing <svg> block while keeping earlier completed <svg> blocks", () => {
    const html =
      '<form><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>' +
      '<p>Second diagram</p><svg viewBox="0 0 10 10"><rect x="1"';
    const trimmed = trimIncompleteHtmlTail(html);
    expect(trimmed).toBe('<form><svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg><p>Second diagram</p>');
    const parsed = parseStreamingFormHtml(html);
    const blocks = parsed.sections.flatMap(s => s.blocks);
    expect(blocks.filter(b => b.kind === "svg")).toHaveLength(1);
  });

  it("progressively parses streaming form HTML without leaking half-open tags", () => {
    const parsed = parseStreamingFormHtml(
      '<form><fieldset><legend>Target environment</legend><label><input type="radio" name="env" value="staging"> Staging</label><label><input type="radio" na',
    );
    expect(parsed.sections).toHaveLength(1);
    expect(spansPlainText(parsed.sections[0]!.title)).toBe("Target environment");
    expect(parsed.fields).toHaveLength(1);
  });
});

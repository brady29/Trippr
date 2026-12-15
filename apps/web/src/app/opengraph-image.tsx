import { ImageResponse } from "next/og";

export const alt = "Gadaboo: plan the big trip together";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const NAVY = "#1f2b4d";
const ORANGE = "#f7941d";
const SOFT = "#5f6880";
const LINE = "#dfe1e6";

const label = { display: "flex", fontSize: 20, letterSpacing: 4, color: SOFT, textTransform: "uppercase" } as const;
const code = { display: "flex", fontSize: 64, fontWeight: 700, color: NAVY, letterSpacing: 2 } as const;

/** Fixed bars for the stub's barcode, drawn, never scanned. */
const BARS = [6, 2, 2, 4, 2, 6, 4, 2, 2, 2, 6, 2, 4, 4, 2, 2, 6, 2, 2, 4, 2, 2, 4, 6, 2, 2, 2, 4, 2, 6];

/** The picture a chat app shows beside a Gadaboo link: a boarding pass from home to anywhere, and what Gadaboo is for. */
export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", background: "#f4f4f2" }}>
        <div style={{ display: "flex", width: 1060, height: 500, borderRadius: 32, background: "#ffffff", border: `2px solid ${LINE}`, overflow: "hidden" }}>
          <div style={{ display: "flex", flexDirection: "column", flexGrow: 1 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: NAVY, color: "#ffffff", padding: "26px 48px" }}>
              <div style={{ display: "flex", alignItems: "center", fontSize: 36, fontWeight: 700 }}>
                <div style={{ display: "flex", width: 44, height: 44, borderRadius: 12, background: ORANGE, marginRight: 16 }} />
                Gadaboo
              </div>
              <div style={{ display: "flex", fontSize: 22, letterSpacing: 6, color: "#b4bdd4" }}>BOARDING PASS</div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", padding: "34px 48px 0" }}>
              <div style={{ display: "flex", alignItems: "flex-end" }}>
                <div style={{ display: "flex", flexDirection: "column" }}>
                  <div style={label}>From</div>
                  <div style={code}>HOME</div>
                </div>
                <div style={{ display: "flex", flexGrow: 1, height: 0, margin: "0 28px 30px", borderTop: `4px dashed ${SOFT}` }} />
                <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
                  <div style={label}>To</div>
                  <div style={code}>ANYWHERE</div>
                </div>
              </div>
              <div style={{ display: "flex", flexDirection: "column", marginTop: 30, paddingTop: 26, borderTop: `2px solid ${LINE}` }}>
                <div style={{ display: "flex", fontSize: 54, fontWeight: 700, color: NAVY }}>Plan the big trip together.</div>
                <div style={{ display: "flex", marginTop: 12, fontSize: 28, color: SOFT }}>Routes, ideas, bookings and budgets for the whole group.</div>
              </div>
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: 210, borderLeft: `4px dashed ${LINE}`, padding: "34px 30px" }}>
            <div style={{ display: "flex", flexDirection: "column" }}>
              <div style={label}>Gate</div>
              <div style={{ display: "flex", fontSize: 40, fontWeight: 700, color: NAVY }}>Sign in</div>
              <div style={{ ...label, marginTop: 22 }}>Seat</div>
              <div style={{ display: "flex", fontSize: 40, fontWeight: 700, color: NAVY }}>Any</div>
            </div>
            <div style={{ display: "flex", height: 92, alignItems: "stretch" }}>
              {BARS.map((w, i) => (
                <div key={i} style={{ display: "flex", width: w, background: i % 2 === 0 ? NAVY : "transparent" }} />
              ))}
            </div>
          </div>
        </div>
      </div>
    ),
    size,
  );
}

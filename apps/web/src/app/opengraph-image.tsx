import { ImageResponse } from "next/og";

export const alt = "Trippr: plan the big trip together";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const tile = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 118,
  height: 150,
  marginRight: 14,
  borderRadius: 6,
  background: "linear-gradient(to bottom, #18203a 0%, #18203a 49%, #03040a 49%, #03040a 51%, #0a0e1c 51%, #0a0e1c 100%)",
  border: "1px solid rgba(122, 247, 255, 0.25)",
  color: "#7af7ff",
  fontSize: 112,
  fontWeight: 700,
} as const;

/** The picture a chat app shows beside a Trippr link: the name on split-flap tiles, and what it is for. */
export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "center", padding: "0 96px", background: "#06070d", color: "#9fb1cf", borderBottom: "6px solid #ff2a6d" }}>
        <div style={{ display: "flex", alignItems: "center", fontSize: 26, letterSpacing: 8, textTransform: "uppercase" }}>
          <div style={{ width: 16, height: 16, borderRadius: 16, background: "#ff2a6d", marginRight: 16 }} />
          Group trip planner
        </div>
        <div style={{ display: "flex", marginTop: 36 }}>
          {[..."TRIPPR"].map((ch, i) => (
            <div key={i} style={tile}>
              {ch}
            </div>
          ))}
        </div>
        <div style={{ display: "flex", marginTop: 44, fontSize: 60, fontWeight: 700, color: "#ffffff" }}>
          Plan the big trip&nbsp;<span style={{ color: "#7af7ff" }}>together</span>.
        </div>
        <div style={{ display: "flex", marginTop: 20, fontSize: 30 }}>Routes, ideas, bookings and budgets for the whole group.</div>
      </div>
    ),
    size,
  );
}

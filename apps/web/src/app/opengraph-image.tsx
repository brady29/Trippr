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
  borderRadius: 12,
  background: "linear-gradient(to bottom, #34373c 0%, #34373c 49%, #0b0c0e 49%, #0b0c0e 51%, #26282c 51%, #26282c 100%)",
  color: "#ffffff",
  fontSize: 112,
  fontWeight: 700,
} as const;

/** The picture a chat app shows beside a Trippr link: the name on split-flap tiles, and what it is for. */
export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "center", padding: "0 96px", background: "#1b1c1f", color: "#c9ccd2" }}>
        <div style={{ display: "flex", alignItems: "center", fontSize: 26, letterSpacing: 8, textTransform: "uppercase" }}>
          <div style={{ width: 16, height: 16, borderRadius: 16, background: "#ff5a4d", marginRight: 16 }} />
          Now boarding
        </div>
        <div style={{ display: "flex", marginTop: 36 }}>
          {[..."TRIPPR"].map((ch, i) => (
            <div key={i} style={tile}>
              {ch}
            </div>
          ))}
        </div>
        <div style={{ display: "flex", marginTop: 44, fontSize: 60, fontWeight: 700, color: "#ffffff" }}>
          Plan the big trip&nbsp;<span style={{ color: "#f2c94c" }}>together</span>.
        </div>
        <div style={{ display: "flex", marginTop: 20, fontSize: 30 }}>Routes, ideas, bookings and budgets for the whole group.</div>
      </div>
    ),
    size,
  );
}

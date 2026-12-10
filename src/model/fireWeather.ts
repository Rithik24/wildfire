// Fire-weather physics shared by the spread model (worker) and the panels.
//
// * Fine dead fuel moisture: equilibrium moisture content (Simard 1968), the same input the
//   Fosberg index uses. One-hour fuels track it within about an hour.
// * Fosberg Fire Weather Index (Fosberg 1978; Goodrick 2002): 0-100, ~50+ is critical.
// * Rothermel (1972) wind and slope factors for a mixed shrub/grass fuel bed
//   (surface-area-to-volume ratio 1500 /ft, packing ratio 0.0173), and Anderson (1983)
//   length-to-breadth ratio of the spreading ellipse.

/** Equilibrium moisture content of fine dead fuels, % (Simard 1968). */
export function emc(tempC: number, rh: number): number {
  const T = (tempC * 9) / 5 + 32;
  const H = Math.max(0, Math.min(100, rh));
  let m: number;
  if (H < 10) m = 0.03229 + 0.281073 * H - 0.000578 * H * T;
  else if (H < 50) m = 2.22749 + 0.160107 * H - 0.01478 * T;
  else m = 21.0606 + 0.005565 * H * H - 0.00035 * H * T - 0.483199 * H;
  return Math.max(0.5, m);
}

/** Fosberg moisture damping (extinction at 30 %): 1 = bone dry, 0 = too wet to carry fire. */
export function moistureDamping(m: number): number {
  const r = Math.min(1, m / 30);
  return Math.max(0, 1 - 2 * r + 1.5 * r * r - 0.5 * r * r * r);
}

/** Fosberg Fire Weather Index from temperature (°C), relative humidity (%) and 10-m wind (km/h). */
export function ffwi(tempC: number, rh: number, windKmh: number): number {
  const U = Math.min(windKmh, 160) * 0.621371; // mph
  return Math.min(100, (moistureDamping(emc(tempC, rh)) * Math.sqrt(1 + U * U)) / 0.3002);
}

/** NWS-style critical fire weather: very dry air with strong wind or gusts. */
export function isCritical(rh: number | null, windKmh: number | null, gustKmh: number | null): boolean {
  if (rh == null) return false;
  const w = windKmh ?? 0;
  const g = gustKmh ?? 0;
  return rh <= 15 && (w >= 32 || g >= 56); // 20 mph sustained or 35 mph gusts
}

export function ffwiClass(v: number): { label: string; color: string } {
  if (v >= 75) return { label: "Extreme", color: "#862e9c" };
  if (v >= 50) return { label: "Critical", color: "#c92a2a" };
  if (v >= 30) return { label: "High", color: "#e8590c" };
  if (v >= 15) return { label: "Moderate", color: "#f59f00" };
  return { label: "Low", color: "#2f9e44" };
}

// Rothermel wind factor phi_w = C * U^B (U = midflame wind, ft/min) for sigma = 1500 /ft.
const C_W = 4.443e-3;
const B_W = 1.3108;
/** Wind adjustment factor from 10-m to midflame height (partially sheltered fuels). */
export const WAF = 0.4;
const KMH_TO_FTMIN = 54.6807;
// Rothermel slope factor phi_s = 5.275 * beta^-0.3 * tan^2(slope), beta = 0.0173
const C_S = 5.275 * Math.pow(0.0173, -0.3);

export function phiWind(u10Kmh: number): number {
  const u = Math.min(Math.max(0, u10Kmh), 60) * WAF * KMH_TO_FTMIN; // beyond ~60 km/h spread is fuel-limited
  return C_W * Math.pow(u, B_W);
}

export function phiSlope(tanSlope: number): number {
  const t = Math.min(1, Math.abs(tanSlope));
  return C_S * t * t;
}

/** Length-to-breadth ratio of the fire ellipse from the combined wind+slope factor (Anderson 1983). */
export function lengthToBreadth(phiE: number, cap = 6): number {
  if (phiE <= 0) return 1;
  const mph = Math.pow(phiE / C_W, 1 / B_W) / 88; // effective midflame wind
  return Math.max(1, Math.min(cap, 0.936 * Math.exp(0.2566 * mph) + 0.461 * Math.exp(-0.1548 * mph) - 0.397));
}

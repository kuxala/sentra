// Product catalog. Imported by the server (API) and by the home page (featured strip).

export const CATEGORIES = [
  { id: "lighting", label: "Lighting" },
  { id: "desk", label: "Desk" },
  { id: "seating", label: "Seating" },
  { id: "storage", label: "Storage" },
];

export const PRODUCTS = [
  { id: "arc-lamp", name: "Arc Desk Lamp", category: "lighting", priceCents: 8900, tone: "#f3d9a4", blurb: "Brass-finish arm, warm 2700K glow, dimmable with a single tap." },
  { id: "clip-light", name: "Clip-on Reading Light", category: "lighting", priceCents: 2900, tone: "#cfdcc9", blurb: "Grips any shelf edge. Soft, flicker-free light for late pages." },
  { id: "oak-riser", name: "Oak Monitor Riser", category: "desk", priceCents: 6400, tone: "#ecd2b4", blurb: "Solid oak, oiled by hand. Lifts the screen to eye level." },
  { id: "felt-mat", name: "Felt Desk Mat", category: "desk", priceCents: 3800, tone: "#d9c7bd", blurb: "Merino felt with stitched edges. Quiet keys, warm wrists." },
  { id: "task-chair", name: "Mesh Task Chair", category: "seating", priceCents: 21900, tone: "#c3d3d6", blurb: "Breathable mesh back, tilt lock and four-way adjustable arms." },
  { id: "cork-footrest", name: "Cork Footrest", category: "seating", priceCents: 3450, tone: "#e6cfa6", blurb: "Natural cork with a gentle rock. Takes the pressure off." },
  { id: "cable-tray", name: "Under-desk Cable Tray", category: "storage", priceCents: 2450, tone: "#d4d9c6", blurb: "Powder-coated steel basket that hides every cable and brick." },
  { id: "pen-cup", name: "Ceramic Pen Cup", category: "storage", priceCents: 1850, tone: "#efc9b8", blurb: "Hand-glazed stoneware, weighted so it never tips." },
];

export const FEATURED_IDS = ["arc-lamp", "oak-riser", "task-chair", "pen-cup"];

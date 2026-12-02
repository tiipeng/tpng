import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { Setup, setupState, setupTexts } from "./views/Setup.js";
import "./styles.css";

// The same page is the company's Zentrale and, while there is no company yet, its setup (tpng opens it).
const root = createRoot(document.getElementById("root")!);
void setupState().then((s) => {
  if (s) setupTexts(s);
  root.render(<StrictMode>{s ? <Setup first={s} /> : <App />}</StrictMode>);
});

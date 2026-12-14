import React from "react";
import { createRoot } from "react-dom/client";
import { StudioApp } from "./StudioApp";

createRoot(document.getElementById("studio-root")!).render(
  <React.StrictMode>
    <StudioApp />
  </React.StrictMode>
);

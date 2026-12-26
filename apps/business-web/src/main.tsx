import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./App";
import { BusinessAuthProvider } from "./auth/BusinessAuthProvider";
import { BUSINESS_BASE_PATH } from "./lib/businessRoutes";
import paths from "../../../shared/web-routing/paths.json";
import "./styles/business.css";

const CreatorStudio = lazy(async () => ({ default: (await import("./creator/CreatorStudio")).CreatorStudio }));
const isCreatorStudio = window.location.pathname === paths.creatorStudioPath || window.location.pathname === paths.creatorStudioPath + "/";
if (isCreatorStudio) document.title = "Nelyon Creator Studio";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isCreatorStudio ? (
      <Suspense fallback={<main aria-busy="true">Cargando Creator Studio…</main>}>
        <CreatorStudio />
      </Suspense>
    ) : (
      <BrowserRouter basename={BUSINESS_BASE_PATH}>
        <BusinessAuthProvider><App /></BusinessAuthProvider>
      </BrowserRouter>
    )}
  </StrictMode>,
);

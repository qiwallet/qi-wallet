import { lazy, Suspense, type ReactNode } from "react";
import { useRoute } from "./lib/router";
import { Landing } from "./landing/Landing";

const Legal = lazy(() => import("./legal/Legal").then((m) => ({ default: m.Legal })));
const Docs = lazy(() => import("./docs/Docs").then((m) => ({ default: m.Docs })));
const NativeApp = lazy(() => import("./native/NativeApp").then((m) => ({ default: m.NativeApp })));

export function App(): ReactNode {
  const route = useRoute();
  if (route === "/") return <Landing />;
  if (route.startsWith("/legal")) {
    return (
      <Suspense fallback={<div className="app-loading" aria-busy="true" />}>
        <Legal path={route} />
      </Suspense>
    );
  }
  if (route.startsWith("/docs")) {
    return (
      <Suspense fallback={<div className="app-loading" aria-busy="true" />}>
        <Docs path={route} />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={<div className="app-loading" aria-busy="true" />}>
      <NativeApp path={route} />
    </Suspense>
  );
}

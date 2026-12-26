import {createRoot} from "react-dom/client";
import {Provider} from "react-redux";
import {BrowserRouter, NavLink, Route, Routes} from "react-router";
import "./site.css";
import "./page.css";
import {store} from "./store";
import {Activity} from "./pages/activity";
import {Apps} from "./pages/apps";
import {Media} from "./pages/media";
import {Firewall} from "./pages/firewall";
import {Health} from "./pages/health";

// Tabs along the top, or along the bottom of a phone, where they get an icon (Lucide).
const TABS = [
  ["/apps", "Apps", <><rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/></>],
  ["/", "Activity", <path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>],
  ["/media", "Media", <><path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z"/><path d="m6.2 5.3 3.1 3.9"/><path d="m12.4 3.4 3.1 4"/><path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></>],
  ["/firewall", "Firewall", <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>],
  ["/health", "Health", <><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><path d="M3.22 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27"/></>],
] as const;

createRoot(document.getElementById("app")!).render(
  <Provider store={store}><BrowserRouter>
    <nav id="nav">{TABS.map(([url, name, pic]) => <NavLink key={url} to={url} end><svg viewBox="0 0 24 24" aria-hidden="true">{pic}</svg>{name}</NavLink>)}</nav>
    <Routes>
      <Route path="/" element={<Activity/>}/>
      <Route path="/apps" element={<Apps/>}/>
      <Route path="/media" element={<Media/>}/>
      <Route path="/firewall" element={<Firewall/>}/>
      <Route path="/health" element={<Health/>}/>
      <Route path="*" element={<Activity/>}/>
    </Routes>
  </BrowserRouter></Provider>);

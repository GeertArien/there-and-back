import { NavLink, Outlet, useParams } from "react-router";
import { cn } from "@/lib/utils";
import { VIEWS, tripPath } from "@/lib/views";

const ROUTE = VIEWS.find((v) => v.path === "route")!;

/** The Route view: Brief, Itineraries and Places as a segmented control, the section below. */
export function RouteView() {
  const { tripId = "" } = useParams();
  return (
    <div className="flex flex-col gap-6">
      <nav aria-label="Route" className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
        {ROUTE.sections.map((section) => (
          <NavLink
            key={section.path}
            to={tripPath(tripId, ROUTE.path, section.path)}
            className={({ isActive }) =>
              cn(
                "flex h-11 items-center justify-center rounded-md text-[15px] outline-none focus-visible:ring-2 focus-visible:ring-ring",
                isActive ? "bg-card font-medium text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )
            }
          >
            {section.label}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}

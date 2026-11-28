import { useCallback, useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import {
  CalendarDays, ChartNoAxesCombined, FileText, History, KanbanSquare, LayoutDashboard, LogOut, Menu, Receipt, Settings, Target, Trash2, UserCog, Users, Video, Wallet,
} from "lucide-react";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { useAuth } from "@/context/AuthContext";
import { UserAvatar } from "@/components/common";
import NotificationsBell from "@/components/NotificationsBell";
import GlobalSearch from "@/components/GlobalSearch";
import { cn } from "@/lib/utils";
import { fmtDate, todayISO } from "@/lib/constants";

// Menu laterale raggruppato per sezioni. ADMIN_NAV / EMPLOYEE_NAV restano liste piatte (Impostazioni → pagina iniziale).
const NAV_ITEMS = {
  dashboard: { to: "/", label: "Dashboard", icon: LayoutDashboard, id: "dashboard" },
  home: { to: "/", label: "La mia giornata", icon: LayoutDashboard, id: "dashboard" },
  calendario: { to: "/calendario", label: "Calendario", icon: CalendarDays, id: "calendario" },
  bacheca: { to: "/bacheca", label: "Bacheca lavori", icon: KanbanSquare, id: "task" },
  script: { to: "/script-idee", label: "Script & idee", icon: Video, id: "script-idee" },
  clienti: { to: "/clienti", label: "Clienti", icon: Users, id: "clienti" },
  lead: { to: "/lead", label: "Lead", icon: Target, id: "lead" },
  preventivi: { to: "/preventivi", label: "Preventivi", icon: FileText, id: "preventivi" },
  pagamenti: { to: "/pagamenti", label: "Pagamenti", icon: Receipt, id: "pagamenti" },
  spese: { to: "/spese", label: "Spese", icon: Wallet, id: "spese" },
  team: { to: "/team", label: "Team & compensi", icon: UserCog, id: "team" },
  resoconti: { to: "/resoconti", label: "Resoconti", icon: ChartNoAxesCombined, id: "resoconti" },
  registro: { to: "/registro", label: "Registro modifiche", icon: History, id: "registro" },
  cestino: { to: "/cestino", label: "Cestino", icon: Trash2, id: "cestino" },
  impostazioni: { to: "/impostazioni", label: "Impostazioni", icon: Settings, id: "impostazioni" },
};
const section = (title, keys) => ({ title, items: keys.map((k) => NAV_ITEMS[k]) });

export const ADMIN_SECTIONS = [
  section(null, ["dashboard"]),
  section("Lavoro", ["calendario", "bacheca", "script"]),
  section("Clienti", ["clienti", "lead", "preventivi"]),
  section("Soldi", ["pagamenti", "spese", "team", "resoconti"]),
  section("Sistema", ["registro", "cestino", "impostazioni"]),
];
export const EMPLOYEE_SECTIONS = [
  section(null, ["home"]),
  section("Lavoro", ["calendario", "bacheca"]),
  section("Sistema", ["impostazioni"]),
];
export const ADMIN_NAV = ADMIN_SECTIONS.flatMap((s) => s.items);
export const EMPLOYEE_NAV = EMPLOYEE_SECTIONS.flatMap((s) => s.items);

// Mostra una sfumatura in alto/in basso quando nella lista ci sono voci nascoste.
function useScrollShadows() {
  const ref = useRef(null);
  const [shadow, setShadow] = useState({ top: false, bottom: false });
  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const top = el.scrollTop > 2;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 2;
    setShadow((s) => (s.top === top && s.bottom === bottom ? s : { top, bottom }));
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    update();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    window.addEventListener("resize", update);
    return () => { ro?.disconnect(); window.removeEventListener("resize", update); };
  }, [update]);
  return { ref, shadow, onScroll: update };
}

// Colori del menu: grigio scuro neutro, uguale col tema chiaro e scuro (valori espliciti, non toccati da dark-theme.css).
function SidebarBody({ onNavigate }) {
  const { user, isAdmin, logout } = useAuth();
  const navigate = useNavigate();
  const sections = isAdmin ? ADMIN_SECTIONS : EMPLOYEE_SECTIONS;
  const { ref, shadow, onScroll } = useScrollShadows();
  return (
    <div className="flex h-full flex-col border-r border-[#27272a] bg-[#18181b] text-[#a1a1aa]" data-testid="sidebar">
      <div className="flex h-14 shrink-0 items-center gap-2.5 px-6">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-600 text-sm font-extrabold text-accent-foreground ring-1 ring-inset ring-white/10">S</div>
        <div className="leading-tight">
          <p className="text-sm font-bold text-[#fafafa]">SMM Gestionale</p>
          <p className="text-[10px] uppercase tracking-widest text-[#71717a]">Agency suite</p>
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <nav ref={ref} onScroll={onScroll} className="sidebar-scroll h-full overflow-y-auto px-3 pb-2 pt-1">
          <div>
            {sections.map((sec, i) => (
              <div key={sec.title || i} className="space-y-px" data-testid={`nav-section-${sec.title ? sec.title.toLowerCase() : "home"}`}>
                {sec.title && <p className="mb-1 mt-4 px-3 text-[10px] font-semibold uppercase tracking-[0.18em] text-[#71717a]">{sec.title}</p>}
                {sec.items.map(({ to, label, icon: Icon, id }) => (
                  <NavLink
                    key={to}
                    to={to}
                    end={to === "/"}
                    onClick={onNavigate}
                    data-testid={`nav-${id}`}
                    className={({ isActive }) =>
                      cn(
                        "group relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                        isActive ? "bg-white/[0.08] text-white" : "text-[#a1a1aa] hover:bg-white/5 hover:text-[#fafafa]"
                      )
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {isActive && <span aria-hidden className="absolute inset-y-1.5 left-0 w-[2px] rounded-full bg-accent-400" data-testid="nav-active-bar" />}
                        <Icon className="h-4 w-4 shrink-0" />
                        <span className="truncate">{label}</span>
                      </>
                    )}
                  </NavLink>
                ))}
              </div>
            ))}
          </div>
        </nav>
        <div aria-hidden className={cn("pointer-events-none absolute inset-x-0 top-0 h-6 bg-gradient-to-b from-[#18181b] to-transparent transition-opacity", shadow.top ? "opacity-100" : "opacity-0")} />
        <div aria-hidden className={cn("pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[#18181b] to-transparent transition-opacity", shadow.bottom ? "opacity-100" : "opacity-0")} />
      </div>
      <div className="mx-3 mb-3 mt-1 shrink-0 rounded-xl bg-white/5 p-2">
        <div className="flex items-center gap-2.5">
          <UserAvatar name={user?.name} url={user?.avatar_url} size="sm" className="h-8 w-8 bg-white/10 text-[#fafafa]" testId="sidebar-avatar" />
          <div className="min-w-0 flex-1 leading-tight">
            <p className="truncate text-sm font-semibold text-[#fafafa]" data-testid="sidebar-user-name">{user?.name}</p>
            <p className="text-xs text-[#71717a]" data-testid="sidebar-user-role">{isAdmin ? "Amministratore" : "Dipendente"}</p>
          </div>
          <button
            data-testid="logout-button"
            onClick={() => { logout(); navigate("/login"); }}
            className="rounded-lg p-2 text-[#a1a1aa] transition-colors hover:bg-white/10 hover:text-[#fafafa]"
            title="Esci"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

export default function AppShell() {
  const [open, setOpen] = useState(false);
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 transition-colors dark:bg-slate-900 dark:text-slate-100">
      <aside className="fixed inset-y-0 left-0 hidden w-64 md:block">
        <SidebarBody />
      </aside>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="left" className="w-64 border-0 bg-[#18181b] p-0 text-[#a1a1aa] [&>button]:z-10 [&>button]:text-[#a1a1aa] [&>button]:ring-offset-[#18181b] [&>button]:data-[state=open]:bg-transparent [&>button:hover]:text-[#fafafa]">
          <SidebarBody onNavigate={() => setOpen(false)} />
        </SheetContent>
      </Sheet>
      <div className="md:pl-64">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-slate-200/70 bg-slate-50/80 px-4 backdrop-blur-xl dark:border-slate-700/70 dark:bg-slate-900/80 sm:px-8">
          <button className="min-h-11 min-w-11 rounded-lg p-2 hover:bg-slate-200/60 md:hidden" onClick={() => setOpen(true)} data-testid="mobile-menu-button">
            <Menu className="h-5 w-5" />
          </button>
          <p className="hidden text-sm text-slate-500 md:block" data-testid="topbar-date">
            <span className="capitalize">{new Date().toLocaleDateString("it-IT", { weekday: "long" })}</span> {fmtDate(todayISO())}
          </p>
          <div className="flex items-center gap-2">
            <GlobalSearch />
            <NotificationsBell />
          </div>
        </header>
        <main className="mx-auto max-w-[1400px] px-4 py-8 sm:px-8 lg:py-10">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

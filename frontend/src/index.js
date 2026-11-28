import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@/index.css";
import "@/dark-theme.css";
import App from "@/App";
import { applyCachedTheme } from "@/lib/theme";
import { applyCachedAccent } from "@/lib/accent";

// Applica l'ultimo tema usato prima del primo disegno, così non c'è il lampo chiaro (anche nel login).
applyCachedTheme();
// Idem per il colore d'accento: niente lampo del colore predefinito prima che arrivi il profilo.
applyCachedAccent();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      refetchOnWindowFocus: false,
    },
  },
});

const root = ReactDOM.createRoot(document.getElementById("root"));
root.render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </React.StrictMode>,
);

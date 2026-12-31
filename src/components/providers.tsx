"use client";

import { Toaster } from "sonner";
import { LanguageProvider, useLanguage } from "@/i18n";
import { AuthProvider } from "@/state/auth";
import { ThemeProvider, useTheme } from "./theme";
import type { ReactNode } from "react";

function LocalizedToaster() {
  const { language } = useLanguage();
  const { theme } = useTheme();
  return <Toaster richColors theme={theme} position={language === "ar" ? "top-left" : "top-right"} />;
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider>
      <LanguageProvider>
        <AuthProvider>
          {children}
          <LocalizedToaster />
        </AuthProvider>
      </LanguageProvider>
    </ThemeProvider>
  );
}

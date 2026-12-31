"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { DirectionProvider } from "@radix-ui/react-direction";
import { cn } from "@/lib/utils";
import {
  applyDocumentLanguage,
  getLanguage,
  setLanguage as persistLanguage,
  subscribeLanguage,
  translateText,
  type Language,
} from "./core";

type LanguageContextValue = {
  language: Language;
  setLanguage: (language: Language) => void;
  t: (source: string) => string;
};

const LanguageContext = createContext<LanguageContextValue | null>(null);

type TextState = { original: string; translated: string };

const textStates = new WeakMap<Text, TextState>();
const attributeStates = new WeakMap<Element, Map<string, TextState>>();
const TRANSLATED_ATTRIBUTES = ["placeholder", "title", "aria-label", "alt"];

function skippedElement(element: Element | null) {
  return !!element?.closest("[data-no-translate], script, style, noscript, textarea, code, pre");
}

function translateNode(node: Text, language: Language) {
  if (skippedElement(node.parentElement)) return;
  const current = node.nodeValue ?? "";
  const state = textStates.get(node);
  const original = state && current === state.translated ? state.original : current;
  const translated = translateText(original, language);
  textStates.set(node, { original, translated });
  if (current !== translated) node.nodeValue = translated;
}

function translateAttribute(element: Element, name: string, language: Language) {
  if (skippedElement(element)) return;
  const current = element.getAttribute(name);
  if (current === null) return;
  let states = attributeStates.get(element);
  if (!states) {
    states = new Map<string, TextState>();
    attributeStates.set(element, states);
  }
  const state = states.get(name);
  const original = state && current === state.translated ? state.original : current;
  const translated = translateText(original, language);
  states.set(name, { original, translated });
  if (current !== translated) element.setAttribute(name, translated);
}

function applyTree(root: HTMLElement, language: Language) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    translateNode(node as Text, language);
    node = walker.nextNode();
  }
  const elements = [root, ...Array.from(root.querySelectorAll("*"))];
  for (const element of elements) {
    for (const attribute of TRANSLATED_ATTRIBUTES) translateAttribute(element, attribute, language);
  }
}

function restoreTree(root: HTMLElement) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const state = textStates.get(node as Text);
    if (state && (node as Text).nodeValue === state.translated) (node as Text).nodeValue = state.original;
    node = walker.nextNode();
  }
  const elements = [root, ...Array.from(root.querySelectorAll("*"))];
  for (const element of elements) {
    const states = attributeStates.get(element);
    if (!states) continue;
    for (const [name, state] of states) {
      if (element.getAttribute(name) === state.translated) element.setAttribute(name, state.original);
    }
  }
}

function AutoTranslate({ language }: { language: Language }) {
  useEffect(() => {
    const root = document.body;
    applyDocumentLanguage(language);
    if (language === "en") {
      restoreTree(root);
      return;
    }
    applyTree(root, language);
    let queued = false;
    const observer = new MutationObserver(() => {
      if (queued) return;
      queued = true;
      window.setTimeout(() => {
        queued = false;
        applyTree(root, language);
      }, 0);
    });
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: TRANSLATED_ATTRIBUTES,
    });
    return () => observer.disconnect();
  }, [language]);
  return null;
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() => getLanguage());

  useEffect(() => subscribeLanguage(() => setLanguageState(getLanguage())), []);

  const value = useMemo<LanguageContextValue>(
    () => ({
      language,
      setLanguage: (next) => persistLanguage(next),
      t: (source) => translateText(source, language),
    }),
    [language],
  );

  return (
    <DirectionProvider dir={language === "ar" ? "rtl" : "ltr"}>
      <LanguageContext.Provider value={value}>
        <AutoTranslate language={language} />
        {children}
      </LanguageContext.Provider>
    </DirectionProvider>
  );
}

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) throw new Error("useLanguage must be used inside LanguageProvider");
  return context;
}

export function LanguageSwitcher({ className }: { className?: string }) {
  const { language, setLanguage } = useLanguage();
  return (
    <div
      data-no-translate
      role="group"
      aria-label="Language / اللغة"
      className={cn("flex h-9 items-center rounded-xl border border-border bg-card p-0.5 text-[11px] font-bold shadow-xs", className)}
    >
      <button
        type="button"
        onClick={() => setLanguage("en")}
        aria-pressed={language === "en"}
        className={cn(
          "h-7 rounded-lg px-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          language === "en" ? "bg-navy text-white dark:bg-white dark:text-navy" : "text-muted-foreground hover:text-foreground",
        )}
      >
        EN
      </button>
      <button
        type="button"
        onClick={() => setLanguage("ar")}
        aria-pressed={language === "ar"}
        className={cn(
          "h-7 rounded-lg px-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          language === "ar" ? "bg-navy text-white dark:bg-white dark:text-navy" : "text-muted-foreground hover:text-foreground",
        )}
      >
        العربية
      </button>
    </div>
  );
}

export type { Language };

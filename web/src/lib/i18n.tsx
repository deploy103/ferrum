import { useQuery } from "@tanstack/react-query"
import { createContext, type ReactNode, useContext, useEffect } from "react"
import { api, preferencesKey } from "./api"
import { useAuth } from "./auth"

export type Language = "en" | "ko"

function english(text: string) { return text }
function korean(_english: string, korean: string) { return korean }

const LocaleContext = createContext<{
  language: Language
  loading: boolean
  t: (english: string, korean: string) => string
}>({
  language: "en",
  loading: false,
  t: english,
})

export function LocaleProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const prefs = useQuery({
    queryKey: preferencesKey(user?.id),
    queryFn: ({ signal }) => api.get<{ language?: Language }>("/auth/me/preferences", { signal }),
    enabled: !!user,
    staleTime: 60_000,
  })
  const language = user && prefs.data?.language === "ko" ? "ko" : "en"

  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  return (
    <LocaleContext.Provider value={{ language, loading: prefs.isLoading, t: language === "ko" ? korean : english }}>
      {children}
    </LocaleContext.Provider>
  )
}

// Keep the context and its consumer hook together, as in auth.tsx and theme.tsx.
// eslint-disable-next-line react/only-export-components
export function useLocale() { return useContext(LocaleContext) }

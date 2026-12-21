import { useQuery } from "@tanstack/react-query"
import { createContext, type ReactNode, useContext, useEffect } from "react"
import { getPreferences, preferencesKey } from "./api"
import { useAuth } from "./auth"

export type Language = "en" | "ko"

function english(text: string) { return text }
function korean(_english: string, korean: string) { return korean }

const LocaleContext = createContext<{
  language: Language
  loading: boolean
  loadError: boolean
  retry?: () => void
  t: (english: string, korean: string) => string
}>({
  language: "en",
  loading: false,
  loadError: false,
  t: english,
})

export function LocaleProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  const prefs = useQuery({
    queryKey: preferencesKey(user?.id),
    queryFn: getPreferences<{ language?: Language }>,
    enabled: !!user,
    staleTime: 60_000,
  })
  const savedLanguage = user ? prefs.data?.language : undefined
  const language = savedLanguage ?? "en"

  useEffect(() => {
    document.documentElement.lang = language
  }, [language])

  return (
    <LocaleContext.Provider value={{
      language,
      loading: !savedLanguage && !prefs.isError,
      loadError: !savedLanguage && prefs.isError,
      retry: () => { void prefs.refetch() },
      t: language === "ko" ? korean : english,
    }}>
      {children}
    </LocaleContext.Provider>
  )
}

// Keep the context and its consumer hook together, as in auth.tsx and theme.tsx.
// eslint-disable-next-line react/only-export-components
export function useLocale() { return useContext(LocaleContext) }

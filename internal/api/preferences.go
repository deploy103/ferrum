package api

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"time"
)

// User preferences are small per-account UI settings (language, theme, which
// dashboard opens by default) stored server-side so an account carries its
// look-and-feel across browsers and devices — the browser keeps only a
// fast-paint cache.
//
// Only whitelisted keys are accepted: storing raw JSON would let any
// authenticated user park arbitrary structures in the database on every save.

type userPreferences struct {
	Theme             string `json:"theme"`
	Accent            string `json:"accent"`
	Look              string `json:"look"`
	ActiveDashboardID string `json:"activeDashboardId"`
	Language          string `json:"language"`
	// NotifyEmail opts this account into alert-trigger emails at its own
	// address (users.email), in addition to whatever the admin's global SMTP
	// "to" list already sends to — see internal/notify and poller/alerts.go.
	NotifyEmail bool `json:"notifyEmail"`
	// LandingPage is the route this user opens on after login; empty means
	// "use the org-wide default" (default_preferences.landing_page).
	LandingPage string `json:"landingPage"`
	// Density controls row/list padding across tables and lists app-wide.
	Density string `json:"density"`
}

const defaultLanguage = "en"

var validThemes = map[string]bool{"light": true, "dark": true, "system": true}

// Accent is a named palette, not a raw color — same whitelist reasoning as
// theme: the actual color ramps live in the frontend's index.css, so the
// server just needs to reject anything that isn't one of the known names.
var validAccents = map[string]bool{"oxide": true, "azure": true, "verdant": true, "violet": true, "slate": true, "amber": true, "rose": true, "teal": true}

// Look is a named whole-app visual register (typography, radius, elevation,
// surface tone) — same whitelist reasoning as accent: index.css owns the
// actual token values behind each name.
var validLooks = map[string]bool{
	"enterprise":      true,
	"proxmox":         true,
	"terminal":        true,
	"glassFlightDeck": true,
	"midnight":        true,
	"paper":           true,
	"glassmorphism":   true,
	"neumorphism":     true,
	"brutalist":       true,
	"solarized":       true,
	"highContrast":    true,
	"aurora":          true,
}

// validDensities whitelists the row/list padding modes — see index.css's
// [data-density] rules for what each one actually repaints.
var validDensities = map[string]bool{"comfortable": true, "compact": true}

// validLandingPages whitelists the routes a user (or the org-wide default)
// may land on after login — every top-level nav destination the sidebar
// itself links to (see web/src/components/layout/AppShell.tsx's navGroups).
var validLandingPages = map[string]bool{
	"/": true, "/dashboard": true, "/inventory": true, "/topology": true,
	"/storage": true, "/pools": true, "/ha": true,
	"/backups": true, "/firewall": true, "/alerts": true, "/tasks": true,
	"/ai-assistant": true,
}

// defaultUserPreferences supplies the values for an account with no saved row.
// Appearance defaults are org-wide; language defaults to English for everyone.
func (s *Server) defaultUserPreferences(r *http.Request) (userPreferences, error) {
	defaults, err := s.loadDefaultPreferencesRow(r.Context())
	if err != nil {
		return userPreferences{}, err
	}
	return userPreferences{
		Theme: defaults.theme, Accent: defaults.accent, Look: defaults.look,
		LandingPage: defaults.landingPage, Density: defaults.density, Language: defaultLanguage,
	}, nil
}

// scan reads a saved row, keeping the caller's fallbacks for landing page and density.
func (prefs *userPreferences) scan(row *sql.Row) error {
	var activeDashboardID sql.NullString
	var landingPage sql.NullString
	var density sql.NullString
	var notifyEmail int
	if err := row.Scan(&prefs.Theme, &prefs.Accent, &prefs.Look, &activeDashboardID, &notifyEmail, &landingPage, &density, &prefs.Language); err != nil {
		return err
	}
	prefs.ActiveDashboardID = activeDashboardID.String
	prefs.NotifyEmail = notifyEmail == 1
	if landingPage.Valid && landingPage.String != "" {
		prefs.LandingPage = landingPage.String
	}
	if density.Valid && density.String != "" {
		prefs.Density = density.String
	}
	return nil
}

// A browser tab can retain the previous account in memory after another tab
// changes the shared session cookie. The header asserts identity; it cannot
// select which account the authenticated session may read or write.
func checkPreferencesAccount(w http.ResponseWriter, r *http.Request, userID string) bool {
	if expected := r.Header.Get("X-Ferrum-Preference-Account"); expected != "" && expected != userID {
		writeErrorMsg(w, http.StatusConflict, "preferences account changed")
		return false
	}
	return true
}

func (s *Server) getPreferences(w http.ResponseWriter, r *http.Request) {
	u := userFromContext(r)
	if !checkPreferencesAccount(w, r, u.ID) {
		return
	}
	prefs, err := s.defaultUserPreferences(r)
	if err != nil {
		s.writeError(w, http.StatusInternalServerError, err)
		return
	}
	row := s.db.QueryRowContext(r.Context(),
		`SELECT theme, accent, look, active_dashboard_id, notify_email, landing_page, density, language FROM user_preferences WHERE user_id = ?`, u.ID)
	if err := prefs.scan(row); err != nil && err != sql.ErrNoRows {
		s.writeError(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, prefs)
}

// putPreferences is a partial update: only fields present in the request
// body are changed, so switching your active dashboard doesn't require
// re-sending theme and accent (and vice versa). Pointers distinguish
// "not sent" from "sent as empty".
type preferencesPatch struct {
	Theme             *string `json:"theme"`
	Accent            *string `json:"accent"`
	Look              *string `json:"look"`
	ActiveDashboardID *string `json:"activeDashboardId"`
	NotifyEmail       *bool   `json:"notifyEmail"`
	// LandingPage: "" explicitly clears the override (falls back to the org
	// default), same convention as ActiveDashboardID.
	LandingPage *string `json:"landingPage"`
	Density     *string `json:"density"`
	// RawMessage lets validation reject explicit null without rejecting omission.
	Language json.RawMessage `json:"language"`
}

func (s *Server) putPreferences(w http.ResponseWriter, r *http.Request) {
	u := userFromContext(r)
	if !checkPreferencesAccount(w, r, u.ID) {
		return
	}
	var patch preferencesPatch
	if err := json.NewDecoder(r.Body).Decode(&patch); err != nil {
		writeErrorMsg(w, http.StatusBadRequest, "expected a JSON object")
		return
	}

	prefs, err := s.defaultUserPreferences(r)
	if err != nil {
		s.writeError(w, http.StatusInternalServerError, err)
		return
	}

	if patch.Language != nil {
		var language string
		if err := json.Unmarshal(patch.Language, &language); err != nil || (language != "en" && language != "ko") {
			writeErrorMsg(w, http.StatusBadRequest, "language must be one of: en, ko")
			return
		}
		prefs.Language = language
	}
	if patch.Theme != nil {
		if !validThemes[*patch.Theme] {
			writeErrorMsg(w, http.StatusBadRequest, "theme must be one of: light, dark, system")
			return
		}
		prefs.Theme = *patch.Theme
	}
	if patch.Accent != nil {
		if !validAccents[*patch.Accent] {
			writeErrorMsg(w, http.StatusBadRequest, "accent must be one of: oxide, azure, verdant, violet, slate, amber, rose, teal")
			return
		}
		prefs.Accent = *patch.Accent
	}
	if patch.Look != nil {
		if !validLooks[*patch.Look] {
			writeErrorMsg(w, http.StatusBadRequest, "look must be one of: enterprise, proxmox, terminal, glassFlightDeck, midnight, paper, glassmorphism, neumorphism, brutalist, solarized, highContrast, aurora")
			return
		}
		prefs.Look = *patch.Look
	}
	if patch.ActiveDashboardID != nil {
		if *patch.ActiveDashboardID != "" {
			var exists int
			err := s.db.QueryRowContext(r.Context(), `SELECT 1 FROM dashboards WHERE id = ? AND user_id = ?`, *patch.ActiveDashboardID, u.ID).Scan(&exists)
			if err == sql.ErrNoRows {
				writeErrorMsg(w, http.StatusBadRequest, "dashboard not found")
				return
			}
			if err != nil {
				s.writeError(w, http.StatusInternalServerError, err)
				return
			}
		}
		prefs.ActiveDashboardID = *patch.ActiveDashboardID
	}
	if patch.NotifyEmail != nil {
		prefs.NotifyEmail = *patch.NotifyEmail
	}
	if patch.LandingPage != nil {
		if *patch.LandingPage != "" && !validLandingPages[*patch.LandingPage] {
			writeErrorMsg(w, http.StatusBadRequest, "unrecognized landing page")
			return
		}
		prefs.LandingPage = *patch.LandingPage
	}
	if patch.Density != nil {
		if !validDensities[*patch.Density] {
			writeErrorMsg(w, http.StatusBadRequest, "density must be one of: comfortable, compact")
			return
		}
		prefs.Density = *patch.Density
	}

	var activeDashboardID any
	if prefs.ActiveDashboardID != "" {
		activeDashboardID = prefs.ActiveDashboardID
	}
	var landingPage any
	if prefs.LandingPage != "" {
		landingPage = prefs.LandingPage
	}
	// Use defaults for inserts only. On conflict, keep the latest stored values
	// for omitted fields so simultaneous saves cannot clobber each other.
	row := s.db.QueryRowContext(r.Context(), `
		INSERT INTO user_preferences (user_id, theme, accent, look, active_dashboard_id, notify_email, landing_page, density, language, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (user_id) DO UPDATE SET
			theme = CASE WHEN ? THEN excluded.theme ELSE user_preferences.theme END,
			accent = CASE WHEN ? THEN excluded.accent ELSE user_preferences.accent END,
			look = CASE WHEN ? THEN excluded.look ELSE user_preferences.look END,
			active_dashboard_id = CASE WHEN ? THEN excluded.active_dashboard_id ELSE user_preferences.active_dashboard_id END,
			notify_email = CASE WHEN ? THEN excluded.notify_email ELSE user_preferences.notify_email END,
			landing_page = CASE WHEN ? THEN excluded.landing_page ELSE user_preferences.landing_page END,
			density = CASE WHEN ? THEN excluded.density ELSE user_preferences.density END,
			language = CASE WHEN ? THEN excluded.language ELSE user_preferences.language END,
			updated_at = excluded.updated_at
		RETURNING theme, accent, look, active_dashboard_id, notify_email, landing_page, density, language`,
		u.ID, prefs.Theme, prefs.Accent, prefs.Look, activeDashboardID, boolToInt(prefs.NotifyEmail), landingPage, prefs.Density, prefs.Language, time.Now().UTC().Format(time.RFC3339),
		patch.Theme != nil, patch.Accent != nil, patch.Look != nil, patch.ActiveDashboardID != nil,
		patch.NotifyEmail != nil, patch.LandingPage != nil, patch.Density != nil, patch.Language != nil)
	if err := prefs.scan(row); err != nil {
		s.writeError(w, http.StatusInternalServerError, err)
		return
	}
	// Only the fields actually sent are worth a log line — logging every field
	// on every dashboard switch (and vice versa) would drown the audit log in
	// noise for what's a routine, frequent action.
	if patch.Theme != nil {
		s.audit(r, "preferences.theme", "settings", prefs.Theme)
	}
	if patch.Accent != nil {
		s.audit(r, "preferences.accent", "settings", prefs.Accent)
	}
	if patch.Look != nil {
		s.audit(r, "preferences.look", "settings", prefs.Look)
	}
	writeJSON(w, http.StatusOK, prefs)
}

-- +goose Up
ALTER TABLE user_preferences ADD COLUMN language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'ko'));

-- +goose Down
ALTER TABLE user_preferences DROP COLUMN language;

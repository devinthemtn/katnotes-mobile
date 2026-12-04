// Regenerates test/fixtures/out with the real katnotes code (npm run golden).
// Expects the desktop repo checked out next to this one: ../katnotes.
module github.com/devinthemtn/katnotes/golden

go 1.26.8

require github.com/devinthemtn/katnotes v0.0.0

require (
	github.com/sahilm/fuzzy v0.1.1 // indirect
	gopkg.in/yaml.v3 v3.0.1 // indirect
)

replace github.com/devinthemtn/katnotes => ../../../katnotes

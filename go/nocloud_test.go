package fsl

import (
	"os"
	"testing"
)

// TestMain keeps every test away from Google and from this machine's sign-in: a test that
// needs Storage or a sign-in puts a fake in place of these.
func TestMain(m *testing.M) {
	home, err := os.MkdirTemp("", "fsl-no-sign-in")
	if err != nil {
		panic(err)
	}
	for name, value := range map[string]string{
		"HOME": home, "APPDATA": home, "GOOGLE_APPLICATION_CREDENTIALS": "",
		"GCE_METADATA_HOST": "127.0.0.1:1", "STORAGE_EMULATOR_HOST": "127.0.0.1:1",
	} {
		os.Setenv(name, value)
	}
	status := m.Run()
	os.RemoveAll(home)
	os.Exit(status)
}

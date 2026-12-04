//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
)

func openBrowser(url string) error {
	cmd := exec.Command("xdg-open", url)
	if runtime.GOOS == "darwin" {
		cmd = exec.Command("open", url)
	}
	return cmd.Start()
}

func showError(title, message string) {
	fmt.Fprintf(os.Stderr, "%s: %s\n", title, message)
}

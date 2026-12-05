#!/bin/sh

set -eu

ARCH=$(uname -m)
export ARCH
export OUTPATH=./dist
export ADD_HOOKS="self-updater.hook"
# self-update from our own channel (MinIO bucket "desktop" behind caddy), not GitHub
export UPINFO="${UPINFO:-zsync|https://stoat.zz.dvp.flant.dev/desktop/linux/x64/Stoyak-$ARCH.AppImage.zsync}"

cp -v ./assets/desktop/icon.svg ./AppDir/.DirIcon
cp -v ./assets/desktop/icon.svg ./AppDir/dev.flant.zz.Stoyak.svg
cp -v ./dev.flant.zz.Stoyak.desktop ./AppDir/

# Deploy dependencies
quick-sharun ./AppDir/bin/*

# Turn AppDir into AppImage
quick-sharun --make-appimage

# Test the app for 12 seconds, if the test fails due to the app
# having issues running in the CI use --simple-test instead
quick-sharun --test ./dist/*.AppImage
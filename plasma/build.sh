#!/bin/sh
# Assembles and (re)installs the Plasma wallpaper. The renderer, stories and analyzer are the shared
# files from ../web and ../analyzer; they are copied into the package (not kept in git twice).
set -e
cd "$(dirname "$0")"
rm -rf package/contents/web package/contents/code
mkdir -p package/contents/code
cp -r ../web package/contents/web
rm -f package/contents/web/settings.html   # Plasma has its own settings page (contents/ui/config.qml)
cp ../analyzer/analyze_video.py package/contents/code/
if [ "$1" = "install" ]; then
    kpackagetool6 -t Plasma/Wallpaper -u package 2>/dev/null || kpackagetool6 -t Plasma/Wallpaper -i package
    echo "Restart Plasma to load the new version: systemctl --user restart plasma-plasmashell.service"
fi

cmake_minimum_required(VERSION 3.21)
project(fractaldream VERSION 1.0 LANGUAGES CXX)

# Linux tray app: the shared web renderer (../web) behind the desktop on every monitor.
# Wayland: wlr-layer-shell background surfaces (LayerShellQt). X11: _NET_WM_WINDOW_TYPE_DESKTOP windows.

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)

find_package(Qt6 6.5 REQUIRED COMPONENTS Widgets DBus Network WebEngineWidgets WebChannel)
find_package(LayerShellQt QUIET)
find_package(PkgConfig QUIET)
if(PkgConfig_FOUND)
    pkg_check_modules(XCB QUIET IMPORTED_TARGET xcb)
endif()

add_executable(fractaldream
    src/main.cpp
    src/app.cpp
    src/settings.cpp
    src/webhost.cpp
    src/wallpaperwindow.cpp
    src/settingswindow.cpp
    src/videoimport.cpp
    src/desktop.cpp
    src/plasma.cpp
    src/videoserver.cpp
)
target_link_libraries(fractaldream PRIVATE Qt6::Widgets Qt6::DBus Qt6::Network Qt6::WebEngineWidgets Qt6::WebChannel)

if(LayerShellQt_FOUND)
    target_link_libraries(fractaldream PRIVATE LayerShellQt::Interface)
    target_compile_definitions(fractaldream PRIVATE HAVE_LAYERSHELL)
else()
    message(WARNING "LayerShellQt not found: no wallpaper on Wayland compositors (install layer-shell-qt)")
endif()
if(XCB_FOUND)
    target_link_libraries(fractaldream PRIVATE PkgConfig::XCB)
    target_compile_definitions(fractaldream PRIVATE HAVE_XCB)
else()
    message(WARNING "xcb not found: no wallpaper on X11")
endif()

include(GNUInstallDirs)
install(TARGETS fractaldream RUNTIME DESTINATION ${CMAKE_INSTALL_BINDIR})
install(DIRECTORY ../web/ DESTINATION ${CMAKE_INSTALL_DATADIR}/fractaldream/web)
install(FILES ../analyzer/analyze_video.py DESTINATION ${CMAKE_INSTALL_DATADIR}/fractaldream/analyzer)
install(FILES fractaldream.desktop DESTINATION ${CMAKE_INSTALL_DATADIR}/applications)
install(FILES fractaldream.png DESTINATION ${CMAKE_INSTALL_DATADIR}/icons/hicolor/256x256/apps)

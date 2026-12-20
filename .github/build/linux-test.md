# Stoyak Test для Linux x64

Архив содержит клиент Electron и нативный модуль трансляции. Нужна сессия Wayland на Linux x86-64 с системными библиотеками уровня Ubuntu 24.04, OpenSSL 3, GStreamer 1.24 или новее и PipeWire.

В Ubuntu 24.04 основные зависимости захвата можно установить командой

```sh
sudo apt install gstreamer1.0-tools gstreamer1.0-plugins-good gstreamer1.0-plugins-base gstreamer1.0-plugins-bad gstreamer1.0-pipewire pipewire wireplumber xdg-desktop-portal
```

Нужен также провайдер портала ScreenCast для текущего рабочего стола, например xdg-desktop-portal-gnome или xdg-desktop-portal-kde. Для аппаратного H.264 установите драйверы своей видеокарты с поддержкой кодирования. Доступность NVENC, VA-API и QSV зависит от оборудования и сборки плагинов GStreamer.

Распакуйте архив в каталог пользователя. В каталоге `Stoyak Test-linux-x64` проверьте наличие плагинов и запустите приложение

```sh
./resources/Stoyak-Share/stoyak-share --check-linux
./stoyak-test
```

При отсутствии аппаратного кодировщика доступен Chromium. Профиль Stoyak Test отделён от стабильного клиента. Для обновления Linux-версии скачайте новый архив.

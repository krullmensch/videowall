# WallPlayer

## NDI SDK

Install the NDI SDK for Apple at `/Library/NDI SDK for Apple` (including `include/Processing.NDI.Lib.h` and `lib/macOS/libndi.dylib`). To use another installation location, set `NDI_SDK_DIR` to the SDK root when building with SwiftPM. If the header is absent, the NDI targets are omitted and the player can only use `NullSink` (it cannot transmit NDI). The production player entry point is implemented separately.

Run NDI discovery tests on a Mac with the SDK and runtime installed using `NDI_TESTS=1 swift test --filter NDISinkTests`. They are excluded from the SDK-less package; with the SDK present but `NDI_TESTS` unset, they skip.

// Link the Swift intents into the main app image. Electron still owns the
// application loop, its helpers, and the Node entry point used by artemio-cli.
#include <cerrno>
#include <cstdlib>
#include <fcntl.h>
#include <unistd.h>

extern "C" int ElectronMain(int, char**);
extern "C" int ElectronInitializeICUandStartNode(int, char**);
namespace electron::fuses { bool IsRunAsNodeEnabled(); }

int main(int argc, char** argv) {
    // LaunchServices may leave the standard descriptors closed. Reserve them
    // before libuv creates pipes or opens files.
    for (int fd = 0; fd <= STDERR_FILENO; ++fd) {
        if (fcntl(fd, F_GETFD) == -1 && errno == EBADF && open("/dev/null", O_RDWR) != fd)
            return EXIT_FAILURE;
    }
    const char* node = std::getenv("ELECTRON_RUN_AS_NODE");
    if (node && *node && electron::fuses::IsRunAsNodeEnabled())
        return ElectronInitializeICUandStartNode(argc, argv);
    return ElectronMain(argc, argv);
}

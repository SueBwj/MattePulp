/* For Linux libcs without a renameat2 wrapper, use the target's own ABI. */
#define _GNU_SOURCE
#include <errno.h>
#include <sys/syscall.h>
#include <unistd.h>

int renameat2(int from_dir, const char *from, int to_dir, const char *to, unsigned flags)
{
#ifdef SYS_renameat2
    return syscall(SYS_renameat2, from_dir, from, to_dir, to, flags);
#else
    errno = ENOSYS;
    return -1;
#endif
}

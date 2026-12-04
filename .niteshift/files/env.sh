# The toolchain .niteshift/setup installs, ahead of the sandbox's own (its Node is 22; dreamd and the scripts
# need 24). Sourced by setup, by every service, and by login shells (setup adds it to ~/.bashrc).
export BUN_INSTALL=/opt/bun
case ":$PATH:" in
  *":/opt/node24/bin:"*) ;;
  *) export PATH="/opt/node24/bin:/opt/bun/bin:$PATH" ;;
esac

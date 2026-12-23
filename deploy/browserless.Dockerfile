ARG BROWSERLESS_IMAGE=docker.io/browserless/chrome:1.61.1-chrome-stable
FROM ${BROWSERLESS_IMAGE}

# 原镜像面向 headless SwiftShader，默认不带 libEGL；这里补上 Mesa EGL/GL 栈，
# 让 Chrome 的 ANGLE(gl-egl) 能通过系统 EGL 使用 Mesa d3d12 驱动。
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       libegl1 libegl-mesa0 libgl1-mesa-dri libgbm1 \
    && mkdir -p /usr/lib/wsl/lib /usr/lib/wsl/drivers \
    && echo "/usr/lib/wsl/lib" > /etc/ld.so.conf.d/ld.wsl.conf \
    && ldconfig \
    && rm -rf /var/lib/apt/lists/*

# 保持浏览器进程以原镜像的非 root 用户运行
USER blessuser

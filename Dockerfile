# Build environment for PaperWallet Helper release APKs.
# Native libraries record the build machine's paths, so release builds and
# verification builds both run here rather than on the host.

FROM eclipse-temurin:17-jdk-jammy@sha256:73ed442231ec66cfe48cae0b263ce619a75ab96d162ab325f38fc0a269ee3aab

ARG NODE_VERSION=24.19.0
ARG NODE_SHA256=14b342e71204f811bde6153be8e04b62aef63c236fef92b55f9c83154b409647
ARG CMDLINE_TOOLS_VERSION=11076708
ARG CMDLINE_TOOLS_SHA256=2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258
# Ubuntu packages come from a dated snapshot of the archive, so a later build
# gets the same versions.
ARG UBUNTU_SNAPSHOT=20261218T000000Z
# SDK packages are fetched by exact file, not through sdkmanager, which would
# install whatever revision is newest. SHA-1 checked against Google's
# repository2-3.xml; SHA-256 taken from the files that matched.
ARG PLATFORM_ZIP=platform-36_r02.zip
ARG PLATFORM_SHA256=37607369a28c5b640b3a7998868d45898ebcb777565a0e85f9acf36f29631d2e
ARG BUILDTOOLS_ZIP=build-tools_r36_linux.zip
ARG BUILDTOOLS_SHA256=5d9ac77fb6ff43d9da518a337b4fcf8f9097113df531d99ccefe80ef7ce8250b
ARG BUILDTOOLS35_ZIP=build-tools_r35_linux.zip
ARG BUILDTOOLS35_SHA256=bd3a4966912eb8b30ed0d00b0cda6b6543b949d5ffe00bea54c04c81e1561d88
ARG PLATFORMTOOLS_ZIP=platform-tools_r37.0.3-linux.zip
ARG PLATFORMTOOLS_SHA256=214548146cadb2ca3508143d8a1d4be4c59de5bb837253e3ede89ed74cf450d1
ARG NDK_ZIP=android-ndk-r27b-linux.zip
ARG NDK_SHA256=33e16af1a6bbabe12cad54b2117085c07eab7e4fa67cdd831805f0e94fd826c1
ARG CMAKE_ZIP=cmake-3.22.1-linux.zip
ARG CMAKE_SHA256=9196644852a978012caf7a4067ba1898debf6cc204c3341562771e31080d6869

ENV ANDROID_SDK_ROOT=/opt/android-sdk
ENV ANDROID_HOME=/opt/android-sdk
ENV PATH=/opt/node/bin:/opt/android-sdk/cmdline-tools/latest/bin:${PATH}

RUN S="https://snapshot.ubuntu.com/ubuntu/${UBUNTU_SNAPSHOT}" && \
    printf 'deb %s jammy main universe\ndeb %s jammy-updates main universe\ndeb %s jammy-security main universe\n' \
        "$S" "$S" "$S" > /etc/apt/sources.list && \
    apt-get -o Acquire::Check-Valid-Until=false update && \
    apt-get install -y --no-install-recommends \
        curl=7.81.0-1ubuntu1.30 unzip=6.0-26ubuntu3.2 git=1:2.34.1-1ubuntu1.20 \
        xz-utils=5.2.5-2ubuntu1.2 python3=3.10.6-1~22.04.1 ca-certificates=20261130ubuntu0.22.04.1 && \
    rm -rf /var/lib/apt/lists/*

RUN curl -fsSL -o /tmp/node.tar.xz \
        "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" && \
    echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum -c - && \
    mkdir -p /opt/node && tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1 && \
    rm /tmp/node.tar.xz

RUN mkdir -p "${ANDROID_SDK_ROOT}/cmdline-tools" && \
    curl -fsSL -o /tmp/cmdline.zip \
        "https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS_VERSION}_latest.zip" && \
    echo "${CMDLINE_TOOLS_SHA256}  /tmp/cmdline.zip" | sha256sum -c - && \
    unzip -q /tmp/cmdline.zip -d "${ANDROID_SDK_ROOT}/cmdline-tools" && \
    mv "${ANDROID_SDK_ROOT}/cmdline-tools/cmdline-tools" "${ANDROID_SDK_ROOT}/cmdline-tools/latest" && \
    rm /tmp/cmdline.zip && \
    yes | sdkmanager --licenses >/dev/null

RUN get() { curl -fsSL -o /tmp/pkg.zip "https://dl.google.com/android/repository/$1" && \
            echo "$2  /tmp/pkg.zip" | sha256sum -c - && unzip -q /tmp/pkg.zip -d "$3" && rm /tmp/pkg.zip; } && \
    cd "${ANDROID_SDK_ROOT}" && mkdir -p platforms build-tools ndk cmake/3.22.1 && \
    get "${PLATFORM_ZIP}" "${PLATFORM_SHA256}" platforms && \
    get "${BUILDTOOLS_ZIP}" "${BUILDTOOLS_SHA256}" build-tools && mv build-tools/android-16 build-tools/36.0.0 && \
    get "${BUILDTOOLS35_ZIP}" "${BUILDTOOLS35_SHA256}" build-tools && mv build-tools/android-15 build-tools/35.0.0 && \
    get "${PLATFORMTOOLS_ZIP}" "${PLATFORMTOOLS_SHA256}" . && \
    get "${NDK_ZIP}" "${NDK_SHA256}" ndk && mv ndk/android-ndk-r27b ndk/27.1.12297006 && \
    get "${CMAKE_ZIP}" "${CMAKE_SHA256}" cmake/3.22.1 && \
    mkdir -p /root/.gradle && echo "android.builder.sdkDownload=false" > /root/.gradle/gradle.properties

WORKDIR /work

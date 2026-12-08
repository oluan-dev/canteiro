#!/bin/zsh
# Compila a janela flutuante do Mac (Apple Silicon e Intel).
set -e
cd "${0:A:h}"
T=$(mktemp -d)
for arq in arm64 x86_64; do
  swiftc -O -swift-version 5 -target $arq-apple-macosx12.0 pip.swift -o $T/$arq -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker Info.plist
done
lipo -create $T/arm64 $T/x86_64 -output canteiro-pip
codesign --force -s - canteiro-pip

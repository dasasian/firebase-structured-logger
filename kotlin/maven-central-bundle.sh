#!/bin/sh
# Builds the libraries and the Gradle plugin, signs every file with your gpg key and packs them
# into the zip that central.sonatype.com takes under "Publish Component". It uploads nothing.
#
#   kotlin/maven-central-bundle.sh
#
# It needs JAVA_HOME, ANDROID_HOME and a gpg key, and gpg asks for the key's passphrase.
set -eu
cd "$(dirname "$0")"

GPG_TTY=$(tty || true)
export GPG_TTY
version=$(sed -n 's/^fslVersion=//p' gradle.properties)
bundle=$PWD/build/maven-central
rm -rf "$bundle"
mkdir -p "$bundle/files"

./gradlew publishToFolder -PfslRepository="$bundle/files"

cd "$bundle/files"
find . -name 'maven-metadata.xml*' -delete
find . -type f ! -name '*.md5' ! -name '*.sha1' ! -name '*.sha256' ! -name '*.sha512' > ../to-sign.txt
while read -r file; do
    gpg --armor --detach-sign "$file" < /dev/null
    gpg --quiet --verify "$file.asc" "$file" 2> /dev/null
done < ../to-sign.txt
zip -qr "../fsl-$version.zip" com

echo "Signed $(wc -l < ../to-sign.txt | tr -d ' ') files: $bundle/fsl-$version.zip"

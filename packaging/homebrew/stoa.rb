# Update version and sha256 together: the release lists the digest in SHA256SUMS.
cask "stoa" do
  version "0.1.5"
  sha256 "76d7fa6c6a14b30db1a695f53edd310463e07d25d881d87a2543ba3be7d24dd4"

  url "https://github.com/chaxus/stoa/releases/download/v#{version}/Stoa-macos.dmg"
  name "Stoa"
  desc "Local-first native AI workbench powered by llama.cpp and Longbridge NSH"
  homepage "https://github.com/chaxus/stoa"

  app "Stoa.app"

  zap trash: [
    "~/Library/Application Support/Stoa",
    "~/Library/Caches/com.chaxus.stoa",
    "~/Library/Preferences/com.chaxus.stoa.plist",
  ]
end

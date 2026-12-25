cask "stoa" do
  version "0.1.5"
  sha256 :no_check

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

{
  inputs = { nixpkgs.url = "github:nixos/nixpkgs/nixpkgs-unstable"; };

  outputs = { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;
      systems = lib.systems.flakeExposed;
      eachSystem = lib.genAttrs systems;

      pkgsFor =
        eachSystem (system: import nixpkgs { localSystem.system = system; });
    in {
      devShells = lib.mapAttrs (system: pkgs: {
        default = pkgs.mkShell {
          strictDeps = true;
          packages = with pkgs; [ bun nodejs-slim eslint prettier web-ext ];
          shellHook = ''
            bun install
          '';
        };
      }) pkgsFor;

      formatter = lib.mapAttrs (system: pkgs: pkgs.nixfmt-classic) pkgsFor;
    };
}

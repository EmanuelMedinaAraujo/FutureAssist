import { CanvasTexture, LinearFilter, SRGBColorSpace } from "three";
import { type Drive, GAP, grid, mapRoutes } from "./drive";

export class DriveDisplay {
  readonly canvas = document.createElement("canvas");
  readonly texture = new CanvasTexture(this.canvas);
  private context = this.canvas.getContext("2d");

  constructor() {
    // Drawn at twice the layout size so it stays sharp on the HUD.
    this.canvas.width = 960;
    this.canvas.height = 400;
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.generateMipmaps = false;
    this.texture.minFilter = LinearFilter;
  }

  draw(drive: Drive, highlighted: boolean) {
    const c = this.context;
    if (!c) return;
    c.setTransform(2, 0, 0, 2, 0, 0);
    c.lineWidth = 1;
    c.fillStyle = "#0a1016";
    c.fillRect(0, 0, 480, 200);
    c.font = '700 14px "Overpass Variable", sans-serif';
    c.fillStyle = "#c3ccd1";
    c.fillText("Rear radar", 18, 28);
    c.fillText(
      drive.detouring ? "Detour to the petrol station" : "Navigation home",
      205,
      28,
    );
    c.strokeStyle = "rgba(238,243,245,0.14)";
    c.beginPath();
    c.moveTo(184, 12);
    c.lineTo(184, 188);
    for (const radius of [34, 65, 98]) {
      c.moveTo(91 + radius * Math.cos(0.35), 62 + radius * Math.sin(0.35));
      c.arc(91, 62, radius, 0.35, Math.PI - 0.35);
    }
    c.stroke();
    c.fillStyle = "#eef3f5";
    c.fillRect(82, 50, 18, 20);
    if (!drive.departed) {
      c.fillStyle = highlighted ? "#ff4b3e" : "#98a3a9";
      c.fillRect(83, 115, 16, 20);
      c.fillText(`${GAP} m`, 106, 133);
    }

    const x = (world: number) => 272 + world * 0.72;
    const y = (world: number) => 142 + world * 0.66;
    c.beginPath();
    for (const line of grid) {
      if (line >= 0) {
        c.moveTo(x(line), 41);
        c.lineTo(x(line), 181);
      }
      if (line >= -144 && line <= 48) {
        c.moveTo(229, y(line));
        c.lineTo(457, y(line));
      }
    }
    c.stroke();
    function line(points: typeof mapRoutes.home, color: string) {
      if (!c) return;
      c.strokeStyle = color;
      c.lineWidth = 3;
      c.beginPath();
      for (const [px, pz] of points) c.lineTo(x(px), y(pz));
      c.stroke();
      c.lineWidth = 1;
    }
    line(mapRoutes.home, drive.detouring ? "#3a4a57" : "#eef3f5");
    if (drive.detouring) line(mapRoutes.station, "#ffb547");
    const player = drive.player;
    c.fillStyle = "#fff";
    c.beginPath();
    c.arc(x(player.x), y(player.z), 5, 0, Math.PI * 2);
    c.fill();
    this.texture.needsUpdate = true;
  }
}

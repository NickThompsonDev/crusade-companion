/**
 * Warcraft Logs report links and codes, as people paste them.
 */
class ReportLink {
  static BASE = "https://forever.warcraftlogs.com/reports/";
  static CODE = /^[A-Za-z0-9]{8,}$/;

  /**
   * @param {string} text a link like https://forever.warcraftlogs.com/reports/AbC123xyz#fight=3, or the code itself
   * @returns {string|null} the report's code
   */
  static code(text) {
    const trimmed = String(text || "").trim();
    const found = /reports\/([A-Za-z0-9]+)/.exec(trimmed);
    const code = found ? found[1] : trimmed;
    return ReportLink.CODE.test(code) ? code : null;
  }

  /**
   * @param {string} code
   * @returns {string|null} the report's page, or null when it isn't a report code
   */
  static url(code) {
    return ReportLink.CODE.test(String(code || "")) ? ReportLink.BASE + code : null;
  }
}

module.exports = ReportLink;

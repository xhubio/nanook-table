import ExcelJS from 'exceljs'
import SpreadsheetColumn from 'spreadsheet-column'
import { ImporterInterface } from './ImporterInterface.js'
import { LoggerInterface, LoggerMemory } from '../logger/index.js'

/**
 * Options for initializing an ImporterXlsx instance.
 */
export interface ImporterXlsxOptions {
  /**
   * An optional logger instance. If not provided, a default LoggerMemory will be used.
   */
  logger?: LoggerInterface
}

/** The numeric codes the spreadsheet format stores for error values. */
const ERROR_CODES: Record<string, number> = {
  '#NULL!': 0,
  '#DIV/0!': 7,
  '#VALUE!': 15,
  '#REF!': 23,
  '#NAME?': 29,
  '#NUM!': 36,
  '#N/A': 42
}

/**
 * An importer for loading Excel spreadsheets.
 *
 * This class implements the ImporterInterface to load Excel files,
 * store the sheets internally, and provide access to individual cell values.
 * It uses the exceljs library to read the file (`.xlsx` only; the legacy `.xls` format is not supported) and SpreadsheetColumn to convert column indices.
 */
export class ImporterXlsx implements ImporterInterface {
  /** Logger instance used for logging operations. */
  logger: LoggerInterface

  /**
   * A map storing the loaded worksheets by their sheet names.
   */
  sheets: Map<string, ExcelJS.Worksheet> = new Map<string, ExcelJS.Worksheet>()

  /** True if the loaded workbook counts dates from 1904 instead of 1900. */
  private date1904 = false

  /**
   * An array of sheet names in the order they appear in the workbook.
   */
  _sheetNames: string[] = [] // eslint-disable-line @typescript-eslint/naming-convention

  /**
   * A converter to map Excel column letters to numbers.
   * The conversion is configured such that the first column corresponds to 0.
   */
  converter: SpreadsheetColumn = new SpreadsheetColumn({ zero: true })

  /**
   * Constructs a new ImporterXlsx instance.
   *
   * @param opts - Options for initializing the importer, including an optional logger.
   */
  constructor(opts: ImporterXlsxOptions = {}) {
    this.logger = opts.logger ?? new LoggerMemory()
  }

  /** The name of the loaded file. */
  filename?: string

  /**
   * Clears all loaded data from the importer to free memory.
   *
   * This method resets the internal sheet names and sheets map.
   */
  clear(): void {
    this._sheetNames = []
    this.sheets = new Map<string, ExcelJS.Worksheet>()
  }

  /**
   * Loads an Excel file and stores its worksheets internally.
   *
   * This method reads the specified `.xlsx` file using the exceljs library, extracts the sheet names,
   * and populates the internal sheets map with each worksheet.
   *
   * @param fileName - The path or name of the Excel file to load.
   * @returns A promise that resolves when the file has been successfully loaded.
   */
  async loadFile(fileName: string) {
    this.filename = fileName
    this.sheets = new Map()
    this._sheetNames = []
    if (/\.xls$/i.test(fileName)) {
      throw new Error(
        `The file '${fileName}' is a legacy .xls workbook. Only .xlsx is supported: open it in a spreadsheet application and save it as .xlsx`
      )
    }
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.readFile(fileName)
    this.date1904 = workbook.properties.date1904 === true

    // Store each sheet in the internal map and record its name.
    workbook.worksheets.forEach((sheet) => {
      this._sheetNames.push(sheet.name)
      this.sheets.set(sheet.name, sheet)
    })
  }

  /**
   * Retrieves the value of a cell from a specified sheet.
   *
   * The cell value is determined by converting the column number (starting at 0) to its Excel column letter,
   * and adjusting the row number (starting at 0) to Excel's 1-based index.
   *
   * @param sheetName - The name of the sheet from which to retrieve the cell value.
   * @param column - The column number (0-based).
   * @param row - The row number (0-based).
   * @returns The cell value as a number, string, or undefined if the cell is empty.
   */
  cellValue(
    sheetName: string,
    column: number,
    row: number
  ): number | string | undefined {
    const sheet = this.sheets.get(sheetName)
    if (sheet === undefined) {
      throw new Error(
        `The sheet with the name '${sheetName}' could not be found in the file '${this.filename}'`
      )
    }
    const address = `${this.converter.fromInt(column)}${row + 1}`
    const cell = sheet.getCell(address)
    // exceljs repeats the value of a merged range in every cell of the range; only the top-left cell holds it.
    if (cell.isMerged && cell.master.address !== cell.address) {
      return undefined
    }
    // `cell.value` of a formula cell loses a cached result of 0; `cell.result` keeps it.
    const value = this.plainValue(
      cell.type === ExcelJS.ValueType.Formula
        ? (cell.result as ExcelJS.CellValue)
        : cell.value
    )
    if (typeof value === 'string') {
      const val = value.trim()
      return val.length === 0 ? undefined : val
    }
    return value
  }

  /**
   * Reduces an exceljs cell value to what the table parsers work with: a string or a number.
   *
   * Formula cells yield their cached result, rich text and hyperlinks their plain text,
   * dates the serial number of the spreadsheet, booleans `TRUE` / `FALSE`
   * and error cells the numeric error code of the spreadsheet format (`#REF!` is 23).
   *
   * @param value - The value as exceljs delivers it.
   * @returns The plain value, or undefined for an empty cell.
   */
  private plainValue(value: ExcelJS.CellValue): number | string | undefined {
    if (value === null || value === undefined) {
      return undefined
    }
    if (typeof value === 'string' || typeof value === 'number') {
      return value
    }
    if (typeof value === 'boolean') {
      return value ? 'TRUE' : 'FALSE'
    }
    if (value instanceof Date) {
      // Days since the epoch of the workbook (1900 system: 1899-12-30, 1904 system: 1904-01-01).
      const epoch = this.date1904
        ? Date.UTC(1904, 0, 1)
        : Date.UTC(1899, 11, 30)
      return (value.getTime() - epoch) / 86_400_000
    }
    if ('richText' in value) {
      return value.richText.map((part) => part.text).join('')
    }
    if ('error' in value) {
      return ERROR_CODES[value.error] ?? value.error
    }
    if ('formula' in value || 'sharedFormula' in value) {
      return this.plainValue(value.result as ExcelJS.CellValue)
    }
    if ('text' in value) {
      return this.plainValue(value.text as ExcelJS.CellValue)
    }
    return undefined
  }

  /**
   * Retrieves the value of a cell from a specified sheet as a string.
   *
   * If the cell contains a number, it converts it to a string.
   *
   * @param sheetName - The name of the sheet.
   * @param column - The column number (0-based).
   * @param row - The row number (0-based).
   * @returns The cell value as a string, or undefined if the cell is empty.
   */
  cellValueString(
    sheetName: string,
    column: number,
    row: number
  ): string | undefined {
    let value = this.cellValue(sheetName, column, row)
    if (value !== undefined && value !== '') {
      if (typeof value === 'number') {
        value = `${value}`
      }
    }
    return value
  }

  /**
   * Retrieves the sheet names of the loaded workbook in their original order.
   *
   * @returns An array of sheet names.
   */
  get sheetNames(): string[] {
    return this._sheetNames
  }
}

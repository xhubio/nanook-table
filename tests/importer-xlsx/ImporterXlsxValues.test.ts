import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import ExcelJS from 'exceljs'

import { ImporterXlsx } from '../../src/importer-xlsx/index.js'

/**
 * What the importer hands to the parsers for the cell kinds that are not a plain
 * string or number. The workbook is written here, so every expectation is read
 * from the value that was written.
 */
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nanook-importer-'))
const FILE = path.join(TEMP, 'values.xlsx')
const SHEET = 'Values'

const TEXT = '  padded text  '
const RICH = ['bold ', 'and plain']
const MERGED = 'merged head'
const FORMULA_ZERO = 0
const FORMULA_TEXT = 'cached'
const SERIAL = 45000

const importer = new ImporterXlsx()

beforeAll(async () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet(SHEET)
  sheet.getCell('A1').value = TEXT
  sheet.getCell('A2').value = {
    richText: [{ font: { bold: true }, text: RICH[0] }, { text: RICH[1] }]
  }
  sheet.getCell('A3').value = MERGED
  sheet.mergeCells('A3:C3')
  sheet.getCell('A4').value = { formula: 'B4-B4', result: FORMULA_ZERO }
  sheet.getCell('A5').value = { formula: 'B5', result: FORMULA_TEXT }
  sheet.getCell('A6').value = true
  sheet.getCell('A7').value = false
  sheet.getCell('A8').value = { error: '#REF!' }
  sheet.getCell('A9').value = new Date(
    Date.UTC(1899, 11, 30) + SERIAL * 86_400_000
  )
  sheet.getCell('A10').value = '   '
  sheet.getCell('A11').value = {
    text: 'link text',
    hyperlink: 'https://example.com'
  }
  await workbook.xlsx.writeFile(FILE)
  await importer.loadFile(FILE)
})

afterAll(() => {
  fs.rmSync(TEMP, { recursive: true, force: true })
})

test('a string is trimmed', () => {
  expect(importer.cellValue(SHEET, 0, 0)).toBe(TEXT.trim())
})

test('rich text yields its plain text', () => {
  expect(importer.cellValue(SHEET, 0, 1)).toBe(RICH.join(''))
})

test('a merged range has its value only in the top-left cell', () => {
  expect(importer.cellValue(SHEET, 0, 2)).toBe(MERGED)
  expect(importer.cellValue(SHEET, 1, 2)).toBeUndefined()
  expect(importer.cellValue(SHEET, 2, 2)).toBeUndefined()
})

test('a formula yields its cached result, also when the result is 0', () => {
  expect(importer.cellValue(SHEET, 0, 3)).toBe(FORMULA_ZERO)
  expect(importer.cellValueString(SHEET, 0, 3)).toBe(String(FORMULA_ZERO))
  expect(importer.cellValue(SHEET, 0, 4)).toBe(FORMULA_TEXT)
})

test('booleans yield TRUE and FALSE', () => {
  expect(importer.cellValue(SHEET, 0, 5)).toBe('TRUE')
  expect(importer.cellValue(SHEET, 0, 6)).toBe('FALSE')
})

test('an error cell yields the numeric error code', () => {
  expect(importer.cellValue(SHEET, 0, 7)).toBe(23)
})

test('a date yields the serial number of the spreadsheet', () => {
  expect(importer.cellValue(SHEET, 0, 8)).toBe(SERIAL)
})

test('a string of blanks and a cell never written are undefined', () => {
  expect(importer.cellValue(SHEET, 0, 9)).toBeUndefined()
  expect(importer.cellValue(SHEET, 25, 99)).toBeUndefined()
})

test('a hyperlink yields its text', () => {
  expect(importer.cellValue(SHEET, 0, 10)).toBe('link text')
})

test('an unknown sheet throws and names sheet and file', () => {
  expect(() => importer.cellValue('nope', 0, 0)).toThrow(
    `The sheet with the name 'nope' could not be found in the file '${FILE}'`
  )
})

test('a legacy .xls file is rejected with a message that says what to do', async () => {
  const legacy = path.join(TEMP, 'legacy.XLS')
  fs.writeFileSync(legacy, 'not read at all')
  const fresh = new ImporterXlsx()
  await expect(fresh.loadFile(legacy)).rejects.toThrow(
    `The file '${legacy}' is a legacy .xls workbook. Only .xlsx is supported`
  )
  expect(fresh.sheetNames).toEqual([])
})

test('clear drops the loaded sheets', async () => {
  const fresh = new ImporterXlsx()
  await fresh.loadFile(FILE)
  expect(fresh.sheetNames).toEqual([SHEET])
  fresh.clear()
  expect(fresh.sheetNames).toEqual([])
})

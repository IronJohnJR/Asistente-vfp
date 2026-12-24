* Variables sin declarar: los casos de L1.
* En VFP asignar a un nombre que no se declaró no es un error: crea la variable como PRIVATE.

define class Suelta as Custom

	oItem = null

	function ConLocal( tcModo as String ) as Boolean
		local lcTexto
		lcTexto = tcModo
		lnTotal = 0
		lnTotal = lnTotal + 1
		return !empty( lcTexto )
	endfunc

	function SinLocal
		lparameters tcModo
		lcOtro = tcModo
	endfunc

	function ConStore
		store 0 to lnA, lnB
	endfunc

	function Bucle
		for lnI = 1 to 10
			this.oItem = lnI
		endfor
	endfunc

	function Miembros
		local loObj
		loObj = createobject( "Custom" )
		this.oItem = 1
		loObj.nX = 2
		with this
			.oItem = 3
		endwith
	endfunc

	function Declaradas( tcModo as String ) as Void
		local lcTexto
		private pcDato
		public gcDato
		dimension laLista[3]
		lcTexto = tcModo
		pcDato = tcModo
		gcDato = tcModo
		laLista[1] = tcModo
		tcModo = "otro"
	endfunc

	function SinPrefijo
		total = 1
		theValue = 2
		pcSuelta = 3
		gcSuelta = 4
		lntotal = 5
	endfunc

	function ConMacro
		local lcQue
		lcQue = "lnOtra"
		lnDesdeMacro = &lcQue
	endfunc

enddefine

procedure Suelto
	lcProcedimiento = "sí"
endproc

* Fuera de un método no se analiza: el cuerpo suelto del .prg no tiene dónde declarar.
lcArchivo = "no avisa"
